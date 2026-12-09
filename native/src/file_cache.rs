//! 64 MiB LRU file & SHA-256 cache validated by (len, mtime_ms) and invalidated on mutate.

use crate::ops_read::sha256_hex;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};

const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Clone)]
struct CacheEntry {
    bytes: Arc<Vec<u8>>,
    revision: Option<String>,
    len: u64,
    mtime_ms: u64,
}

struct FileCacheState {
    map: HashMap<PathBuf, CacheEntry>,
    order: VecDeque<PathBuf>,
    total_bytes: usize,
}

impl FileCacheState {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            total_bytes: 0,
        }
    }

    fn insert(&mut self, key: PathBuf, entry: CacheEntry) {
        let entry_size = entry.bytes.len();
        if let Some(prev) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
        }
        while self.total_bytes + entry_size > MAX_CACHE_BYTES {
            if let Some(oldest) = self.order.pop_front() {
                if let Some(removed) = self.map.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
                }
            } else {
                break;
            }
        }
        if self.total_bytes + entry_size <= MAX_CACHE_BYTES {
            self.total_bytes += entry_size;
            self.map.insert(key.clone(), entry);
            self.order.push_back(key);
        }
    }

    fn invalidate(&mut self, path: &Path) {
        if let Some(removed) = self.map.remove(path) {
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
        }
    }

    fn invalidate_prefix(&mut self, dir: &Path) {
        let keys: Vec<PathBuf> = self
            .map
            .keys()
            .filter(|k| k.starts_with(dir))
            .cloned()
            .collect();
        for key in keys {
            if let Some(removed) = self.map.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
            }
        }
    }
}

static GLOBAL_CACHE: OnceLock<RwLock<FileCacheState>> = OnceLock::new();

fn cache() -> &'static RwLock<FileCacheState> {
    GLOBAL_CACHE.get_or_init(|| RwLock::new(FileCacheState::new()))
}

pub fn read_bytes(path: &Path, len: u64, mtime_ms: u64) -> io::Result<Arc<Vec<u8>>> {
    if len > MAX_SINGLE_FILE_BYTES {
        return fs::read(path).map(Arc::new);
    }

    if let Ok(guard) = cache().read() {
        if let Some(entry) = guard.map.get(path) {
            if entry.len == len && entry.mtime_ms == mtime_ms {
                return Ok(Arc::clone(&entry.bytes));
            }
        }
    }

    let raw = Arc::new(fs::read(path)?);
    if let Ok(mut guard) = cache().write() {
        guard.insert(
            path.to_path_buf(),
            CacheEntry {
                bytes: Arc::clone(&raw),
                revision: None,
                len,
                mtime_ms,
            },
        );
    }
    Ok(raw)
}

pub fn read_with_revision(
    path: &Path,
    len: u64,
    mtime_ms: u64,
) -> io::Result<(Arc<Vec<u8>>, String)> {
    if len > MAX_SINGLE_FILE_BYTES {
        let raw = Arc::new(fs::read(path)?);
        let rev = sha256_hex(&raw);
        return Ok((raw, rev));
    }

    let mut hit_bytes: Option<Arc<Vec<u8>>> = None;
    if let Ok(guard) = cache().read() {
        if let Some(entry) = guard.map.get(path) {
            if entry.len == len && entry.mtime_ms == mtime_ms {
                if let Some(rev) = &entry.revision {
                    return Ok((Arc::clone(&entry.bytes), rev.clone()));
                }
                hit_bytes = Some(Arc::clone(&entry.bytes));
            }
        }
    }

    let raw = match hit_bytes {
        Some(bytes) => bytes,
        None => Arc::new(fs::read(path)?),
    };
    let rev = sha256_hex(&raw);

    if let Ok(mut guard) = cache().write() {
        guard.insert(
            path.to_path_buf(),
            CacheEntry {
                bytes: Arc::clone(&raw),
                revision: Some(rev.clone()),
                len,
                mtime_ms,
            },
        );
    }
    Ok((raw, rev))
}

pub fn invalidate(path: &Path) {
    if let Ok(mut guard) = cache().write() {
        guard.invalidate(path);
    }
}

pub fn invalidate_prefix(dir: &Path) {
    if let Ok(mut guard) = cache().write() {
        guard.invalidate_prefix(dir);
    }
}
