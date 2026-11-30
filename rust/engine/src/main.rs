use meme_engine::{config::Config, router, EngineState};
use std::{error::Error, path::Path};
use tokio::net::TcpListener;

fn main() -> Result<(), Box<dyn Error>> {
    tracing_subscriber::fmt().with_target(false).init();
    let config = Config::load(Path::new(".env"))?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(config.async_workers)
        .thread_name("meme-async")
        .enable_all()
        .build()?;
    let store = meme_storage::Store::open(meme_storage::Options {
        directory: config.storage_directory.clone(), queue_batches: config.storage_queue_batches,
    })?;
    let state = EngineState::new(&config, Some(store.handle()))?;
    let result = runtime.block_on(async move {
        let listener = TcpListener::bind(config.bind).await?;
        tracing::info!(address = %listener.local_addr()?, async_workers = config.async_workers,
            compute_workers = config.compute_workers, "RUST.3 isolated storage ready; no live collector");
        axum::serve(listener, router(state)).with_graceful_shutdown(shutdown_signal()).await?;
        tracing::info!("RUST.3 HTTP stopped");
        Ok::<(), std::io::Error>(())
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
