use meme_engine::{config::Config, router, EngineState};
use std::{error::Error, path::Path};
use tokio::{net::TcpListener, sync::watch};

fn main() -> Result<(), Box<dyn Error>> {
    tracing_subscriber::fmt().with_target(false).init();
    let config = Config::load(Path::new(".env"))?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(config.async_workers)
        .thread_name("meme-async")
        .enable_all()
        .build()?;
    let store = meme_storage::Store::open_archive(meme_storage::Options {
        directory: config.storage_directory.clone(), queue_batches: config.storage_queue_batches,
    })?;
    let state = EngineState::new(&config, Some(store.handle()))?;
    let storage = store.handle();
    let _wallet_locks=config.wallet_state_directory.as_ref().map(|root|meme_engine::wallet_runtime::prepare(&config.storage_directory,root)).transpose().map_err(|e|std::io::Error::other(e.to_string()))?;
    if let Some(root)=&config.participant_state_directory{meme_engine::participant_runtime::validate(&config.storage_directory,root).map_err(|e|std::io::Error::other(e.to_string()))?;}
    let result = runtime.block_on(async move {
        let listener = TcpListener::bind(config.bind).await?;
        let (stop_tx,stop_rx) = watch::channel(false);
        let token_monitor=state.tokens().expect("storage initialized");
        let wallet_monitor=state.wallet();let (wallet_stop,wallet_rx)=watch::channel(false);let (maintenance_stop,maintenance_rx)=watch::channel(false);
        let wallet_tasks=config.wallet_state_directory.clone().map(|root|{
            let dir=config.storage_directory.clone();let m=wallet_monitor.clone();let root2=root.clone();let dir2=dir.clone();let m2=m.clone();
            let observer=tokio::task::spawn_blocking(move||{let result=meme_engine::wallet_runtime::run(&dir,&root,0,m.clone(),Some(wallet_rx));if let Err(e)=&result{m.fail(false);tracing::error!(error=%e,"wallet observer failed");}result});
            let maintenance=tokio::task::spawn_blocking(move||{let result=meme_engine::wallet_runtime::maintain(&dir2,&root2,0,m2.clone(),Some(maintenance_rx));if let Err(e)=&result{m2.fail(true);tracing::error!(error=%e,"wallet maintenance failed");}result});(observer,maintenance)
        });
        let (participant_stop,participant_rx)=watch::channel(false);
        let participant_tasks=config.participant_state_directory.clone().map(|root|{
            let mut tasks=Vec::new();for native in [false,true]{let dir=config.storage_directory.clone();let root=root.clone();let stop=participant_rx.clone();let m=state.participant();tasks.push(tokio::task::spawn_blocking(move||{let result=meme_engine::participant_runtime::run(&dir,&root,native,0,m.clone(),Some(stop));if let Err(e)=&result{m.fail();tracing::error!(error=%e,native,"participant lane stopped");}result}));}tasks
        });
        let collector = config.live.clone().map(|settings|tokio::spawn(
            meme_engine::ingestion::run(settings,storage.clone(),state.compute(),state.ingestion(),stop_rx,token_monitor.clone())));
        let index=tokio::task::spawn_blocking({
            let dir=config.storage_directory.clone();let monitor=token_monitor.clone();let hot=state.ingestion().hot_memory();let stop=stop_tx.subscribe();let wallet=wallet_monitor.clone();
            move||{if let Err(e)=meme_engine::tokens::run_with_wallet(&dir,monitor.clone(),hot.clone(),stop,wallet){
                monitor.failed();hot.fail("TOKEN_INDEX_FAILED");tracing::error!(error=%e,"token index stopped");
            }}
        });
        let recovery=config.live.clone().map(|settings|tokio::spawn(meme_engine::token_recovery::run(
            settings,storage.clone(),token_monitor,state.ingestion(),stop_tx.subscribe(),config.storage_directory.clone())));
        drop(storage);
        tracing::info!(address = %listener.local_addr()?, async_workers = config.async_workers,
            compute_workers = config.compute_workers, live_enabled = config.live.is_some(), "RUST.5S.3R archive-first engine started");
        let signal_tx = stop_tx.clone();
        let http = axum::serve(listener,router(state)).with_graceful_shutdown(async move{
            shutdown_signal().await;
            let _=signal_tx.send(true);
        }).await;
        let _=stop_tx.send(true);
        if let Some(task)=recovery {let _=task.await;}
        let _=index.await;
        let collector_failed=if let Some(task)=collector{!matches!(task.await,Ok(Ok(())))}else{false};
        // Projection is now stopped. Drain the durable wallet cursor first,
        // then let maintenance settle pending work; each has a 30s drain budget.
        let mut wallet_failed=false;
        if let Some((observer,maintenance))=wallet_tasks{
            let _=wallet_stop.send(true);wallet_monitor.notify_stop();
            wallet_failed|=!matches!(observer.await,Ok(Ok(())));
            let _=maintenance_stop.send(true);
            wallet_failed|=!matches!(maintenance.await,Ok(Ok(())));
        }
        let _=participant_stop.send(true);let mut participant_failed=false;
        if let Some(tasks)=participant_tasks{for task in tasks{participant_failed|=!matches!(task.await,Ok(Ok(())));}}
        if collector_failed{return Err(std::io::Error::other("collector failed"));}
        if wallet_failed{return Err(std::io::Error::other("wallet worker failed; durable state retained"));}
        if participant_failed{return Err(std::io::Error::other("participant worker failed; durable state retained"));}
        tracing::info!("RUST.5S.3R archive-first stopped");
        http
    });
    let closed = store.close();
    result?;
    closed?;
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut terminate) => {
                tokio::select! {
                    result = tokio::signal::ctrl_c() => {
                        if let Err(e) = result { tracing::error!(error = %e, "Ctrl-C signal listener failed"); }
                    }
                    _ = terminate.recv() => {}
                }
            }
            Err(e) => {
                tracing::error!(error = %e, "SIGTERM listener failed; shutting down");
            }
        }
    }
    #[cfg(not(unix))]
    {
        if let Err(e) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %e, "Ctrl-C signal listener failed");
        }
    }
}
