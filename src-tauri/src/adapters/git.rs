use std::path::PathBuf;

use anyhow::{anyhow, bail, Result};
use git2::{Commit, ErrorCode, Oid, Repository};
use time::{OffsetDateTime, UtcOffset};

use crate::adapters::Adapter;
use crate::types::{AdapterResult, Node, NodePreview, NodeType};

pub struct GitAdapter {
    repo_path: PathBuf,
}

impl GitAdapter {
    pub fn new(repo_path: impl Into<PathBuf>) -> Self {
        Self {
            repo_path: repo_path.into(),
        }
    }

    fn open(&self) -> Result<Repository> {
        Repository::open(&self.repo_path).map_err(|e| {
            anyhow!(
                "Could not open a git repository at {}: {}",
                self.repo_path.display(),
                e.message()
            )
        })
    }
}

fn find_commit<'r>(repo: &'r Repository, id: &str) -> Result<Commit<'r>> {
    Oid::from_str(id)
        .and_then(|oid| repo.find_commit(oid))
        .map_err(|e| anyhow!("Commit {id} was not found: {}", e.message()))
}

fn commit_to_node(commit: &Commit, parent_id: Option<String>) -> Node {
    let id = commit.id().to_string();
    Node {
        parent_id,
        node_type: NodeType::Commit,
        label: commit
            .summary()
            .unwrap_or("(no message)")
            .chars()
            .take(72)
            .collect(),
        metadata: serde_json::json!({
            "author": commit.author().name().unwrap_or("unknown"),
            "timestamp": commit.time().seconds(),
            "sha": &id[..7],
        }),
        id,
    }
}

/// Formats a commit time in the author's own time zone, as git does.
fn format_time(when: git2::Time) -> String {
    let offset =
        UtcOffset::from_whole_seconds(when.offset_minutes() * 60).unwrap_or(UtcOffset::UTC);
    let Some(date) = OffsetDateTime::from_unix_timestamp(when.seconds())
        .ok()
        .and_then(|d| d.checked_to_offset(offset))
    else {
        return "unknown".to_string();
    };
    let sign = if offset.is_negative() { '-' } else { '+' };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02} {sign}{:02}:{:02}",
        date.year(),
        u8::from(date.month()),
        date.day(),
        date.hour(),
        date.minute(),
        offset.whole_hours().abs(),
        offset.minutes_past_hour().abs(),
    )
}

impl Adapter for GitAdapter {
    fn root(&self) -> Result<Node> {
        let repo = self.open()?;
        let commit = repo
            .head()
            .and_then(|head| head.peel_to_commit())
            .map_err(|e| match e.code() {
                ErrorCode::UnbornBranch => anyhow!(
                    "This git repository has no commits yet: {}",
                    self.repo_path.display()
                ),
                _ => anyhow!("Could not read the current commit: {}", e.message()),
            })?;
        Ok(commit_to_node(&commit, None))
    }

    fn list_children(&self, parent_id: &str) -> Result<AdapterResult> {
        let repo = self.open()?;
        let nodes: Vec<Node> = find_commit(&repo, parent_id)?
            .parents()
            .map(|parent| commit_to_node(&parent, Some(parent_id.to_string())))
            .collect();
        let total = nodes.len();
        Ok(AdapterResult { nodes, total })
    }

    fn get_node(&self, id: &str) -> Result<Node> {
        let repo = self.open()?;
        let commit = find_commit(&repo, id)?;
        Ok(commit_to_node(&commit, None))
    }

    fn preview(&self, id: &str) -> Result<NodePreview> {
        let repo = self.open()?;
        let commit = find_commit(&repo, id)?;
        let author = commit.author();
        Ok(NodePreview::Text {
            text: format!(
                "{}\n\nAuthor: {}\nDate: {}",
                String::from_utf8_lossy(commit.message_bytes()).trim(),
                String::from_utf8_lossy(author.name_bytes()),
                format_time(author.when()),
            ),
            truncated: false,
        })
    }

    fn local_path(&self, _id: &str) -> Result<PathBuf> {
        bail!("A commit is not a file on disk.")
    }

    fn local_file(&self, id: &str) -> Result<PathBuf> {
        self.local_path(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::{Signature, Time};

    #[test]
    fn previews_message_author_and_date() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let tree = repo
            .find_tree(repo.treebuilder(None).unwrap().write().unwrap())
            .unwrap();
        // 2026-12-25 00:30 UTC, written in UTC-8.
        let author = Signature::new("Ada", "ada@example.com", &Time::new(1_798_158_600, -480));
        let author = author.unwrap();
        repo.commit(
            Some("HEAD"),
            &author,
            &author,
            "First\n\nBody\n",
            &tree,
            &[],
        )
        .unwrap();

        let adapter = GitAdapter::new(dir.path());
        let root = adapter.root().unwrap();
        assert_eq!(root.label, "First");
        assert_eq!(
            adapter.preview(&root.id).unwrap(),
            NodePreview::Text {
                text: "First\n\nBody\n\nAuthor: Ada\nDate: 2026-12-24 16:30 -08:00".into(),
                truncated: false,
            }
        );
        assert_eq!(
            adapter.local_path(&root.id).unwrap_err().to_string(),
            "A commit is not a file on disk."
        );
    }
}
