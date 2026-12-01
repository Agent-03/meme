//! Offline archive CLI. JSON summaries go to stdout except get (exact raw bytes).
use meme_storage::archive;
use std::{error::Error,io,path::Path};

fn main()->Result<(),Box<dyn Error>>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    match args.as_slice(){
        [cmd,source,root,after,limit,batch] if cmd=="benchmark"=>archive::benchmark(Path::new(source),Path::new(root),after.parse()?,limit.parse()?,batch.parse()?),
        [cmd,source,root,after,limit] if cmd=="export"=>archive::export(Path::new(source),Path::new(root),after.parse()?,limit.parse()?),
        [cmd,source] if cmd=="checkpoint-live"=>archive::live::checkpoint_live(Path::new(source)),
        [cmd,source] if cmd=="verify-live"=>archive::live::verify_live(Path::new(source)),
        [cmd,root] if cmd=="verify"=>archive::verify(Path::new(root)),
        [cmd,source,root] if cmd=="verify-source"=>archive::verify_source(Path::new(source),Path::new(root)),
        [cmd,root] if cmd=="index"=>archive::index(Path::new(root)),
        [cmd,root,id] if cmd=="get"=>archive::get(Path::new(root),id.parse()?,io::stdout().lock()),
        _=>Err("usage: meme-archive benchmark SOURCE_DIR NEW_DEST AFTER LIMIT BATCH | export SOURCE_DIR ARCHIVE_DIR INITIAL_AFTER LIMIT | checkpoint-live SOURCE_DIR | verify-live SOURCE_DIR | verify ARCHIVE_DIR | verify-source SOURCE_DIR ARCHIVE_DIR | index ARCHIVE_DIR | get ARCHIVE_DIR ID".into()),
    }
}
