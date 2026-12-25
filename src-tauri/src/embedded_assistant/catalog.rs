//! Validated pages from Core's per-instance catalog. Discovery grants no tool access.
use std::collections::BTreeMap;

use serde_json::{json, Value};

const MAX_ENTRIES: usize = 1024;
pub(super) const PAGE_SIZE: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum State {
    Discovered,
    Loaded,
    Unavailable,
}

impl State {
    fn from_row(row: &Value) -> Self {
        if row
            .get("missing_dependencies")
            .is_some_and(|value| !value.is_null() && !value.as_array().is_some_and(Vec::is_empty))
        {
            return Self::Unavailable;
        }
        match (row["status"].as_str(), row["loaded"].as_bool()) {
            (Some("discovered"), Some(false)) => Self::Discovered,
            (Some("loaded"), Some(true)) => Self::Loaded,
            _ => Self::Unavailable,
        }
    }

    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Discovered => "discovered",
            Self::Loaded => "loaded",
            Self::Unavailable => "unavailable",
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Discovered => "已安装，按需加载",
            Self::Loaded => "已加载",
            Self::Unavailable => "暂不可用",
        }
    }
}

#[derive(Default, Debug)]
pub(super) struct Catalog {
    rows: BTreeMap<String, State>,
    total: Option<usize>,
}

pub(super) fn valid_id(name: &str) -> bool {
    (1..=96).contains(&name.len())
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

impl Catalog {
    pub(super) fn state(&self, id: &str) -> Option<State> {
        self.rows.get(id).copied()
    }

    pub(super) fn entries(&self) -> impl Iterator<Item = (&str, State)> {
        self.rows.iter().map(|(id, state)| (id.as_str(), *state))
    }

    pub(super) fn query(&self, dcc: &str, id: &str) -> Value {
        json!({
            "dcc_type": dcc, "instance_id": id, "status": "all",
            "limit": PAGE_SIZE, "offset": self.rows.len(), "response_format": "json"
        })
    }

    /// A page is usable only when the sole responding instance matches the request.
    /// Discard the entire catalog on any error, including overlapping pages.
    pub(super) fn append(&mut self, dcc: &str, id: &str, page: &Value) -> Result<bool, ()> {
        let [owner] = page["instances"].as_array().ok_or(())?.as_slice() else {
            return Err(());
        };
        let rows = page["skills"].as_array().ok_or(())?;
        let total = usize::try_from(page["total"].as_u64().ok_or(())?).map_err(|_| ())?;
        if owner["instance_id"] != id
            || owner["dcc_type"] != dcc
            || owner["skill_count"] != page["total"]
            || total > MAX_ENTRIES
            || self.total.is_some_and(|n| n != total)
            || page["offset"].as_u64() != Some(self.rows.len() as u64)
            || rows.len() > PAGE_SIZE
            || self.rows.len() + rows.len() > total
        {
            return Err(());
        }
        self.total = Some(total);
        for row in rows {
            let name = row["name"]
                .as_str()
                .filter(|name| valid_id(name))
                .ok_or(())?;
            if ["instance_id", "_instance_id"]
                .iter()
                .any(|field| row.get(*field).is_some_and(|value| value != id))
                || row.get("dcc_type").is_some_and(|value| value != dcc)
                || self
                    .rows
                    .insert(name.to_owned(), State::from_row(row))
                    .is_some()
            {
                return Err(());
            }
        }
        let more = self.rows.len() < total;
        if page["truncated"].as_bool() != Some(more)
            || (more
                && (rows.is_empty()
                    || page["next_offset"].as_u64() != Some(self.rows.len() as u64)))
            || (!more && !page["next_offset"].is_null())
        {
            return Err(());
        }
        Ok(more)
    }
}
