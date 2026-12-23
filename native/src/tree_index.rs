use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

const SNAPSHOT_TTL: Duration = Duration::from_secs(5);
const MAX_SNAPSHOTS: usize = 12;

#[derive(Debug, Clone)]
pub struct IndexedPathEntry {
    pub path: PathBuf,
    pub rel_posix: String,
    pub display: String,
    pub is_dir: bool,
    pub is_file: bool,
    pub bytes: u64,
    pub modified_ms: u64,
}

#[derive(Debug)]
pub struct WorkspaceTreeSnapshot {
    pub built_at: Instant,
    pub scan_complete: bool,
    pub scanned: usize,
    pub entries: Vec<IndexedPathEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SnapshotKey {
    root: PathBuf,
    include_hidden: bool,
}

struct TreeIndexState {
    entries: HashMap<SnapshotKey, Arc<WorkspaceTreeSnapshot>>,
}

impl TreeIndexState {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
        }
    }

    fn evict_expired(&mut self, now: Instant) {
        self.entries
            .retain(|_, snap| now.duration_since(snap.built_at) <= SNAPSHOT_TTL);
    }

    fn insert(&mut self, key: SnapshotKey, snapshot: Arc<WorkspaceTreeSnapshot>) {
        let now = Instant::now();
        self.evict_expired(now);
        if self.entries.len() >= MAX_SNAPSHOTS && !self.entries.contains_key(&key) {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, snap)| snap.built_at)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            }
        }
        self.entries.insert(key, snapshot);
    }

    fn invalidate_related(&mut self, target: &Path) {
        self.entries
            .retain(|key, _| !target.starts_with(&key.root) && !key.root.starts_with(target));
    }
}

static PULSE_TREE_INDEX: OnceLock<RwLock<TreeIndexState>> = OnceLock::new();

fn index_lock() -> &'static RwLock<TreeIndexState> {
    PULSE_TREE_INDEX.get_or_init(|| RwLock::new(TreeIndexState::new()))
}

pub fn lookup(root: &Path, include_hidden: bool) -> Option<Arc<WorkspaceTreeSnapshot>> {
    let key = SnapshotKey {
        root: root.to_path_buf(),
        include_hidden,
    };
    let guard = index_lock().read().ok()?;
    let snap = guard.entries.get(&key)?;
    if Instant::now().duration_since(snap.built_at) <= SNAPSHOT_TTL {
        Some(Arc::clone(snap))
    } else {
        None
    }
}

pub fn store(root: PathBuf, include_hidden: bool, snapshot: WorkspaceTreeSnapshot) -> Arc<WorkspaceTreeSnapshot> {
    let arc = Arc::new(snapshot);
    let key = SnapshotKey {
        root,
        include_hidden,
    };
    if let Ok(mut guard) = index_lock().write() {
        guard.insert(key, Arc::clone(&arc));
    }
    arc
}

pub fn invalidate_path(path: &Path) {
    if let Ok(mut guard) = index_lock().write() {
        guard.invalidate_related(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_lookup_and_invalidate_by_prefix() {
        let root = PathBuf::from("pulse-test-virtual-root");
        let snap = WorkspaceTreeSnapshot {
            built_at: Instant::now(),
            scan_complete: true,
            scanned: 1,
            entries: vec![],
        };
        store(root.clone(), false, snap);
        assert!(lookup(&root, false).is_some());
        invalidate_path(&root.join("nested").join("file.rs"));
        assert!(lookup(&root, false).is_none());
    }
}
