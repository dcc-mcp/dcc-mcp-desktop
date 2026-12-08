use serde::Serialize;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct SkillStub {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub source: String,
    pub path: String,
    pub has_tools_yaml: bool,
    pub estimated_tokens: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct HydratedSkill {
    pub id: String,
    pub name: String,
    pub content: String,
    pub tools_yaml: Option<String>,
    pub token_estimate: u32,
}

fn user_home() -> PathBuf {
    env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn skill_roots() -> Vec<(String, PathBuf)> {
    let home = user_home();
    vec![
        ("agents".to_string(), home.join(".agents").join("skills")),
        ("codex".to_string(), home.join(".codex").join("skills")),
        ("claude".to_string(), home.join(".claude").join("skills")),
    ]
}

fn parse_frontmatter(raw: &str, fallback_id: &str) -> (String, String) {
    let mut name = fallback_id.to_string();
    let mut description = String::new();
    let trimmed = raw.trim_start_matches('\u{feff}');
    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some(end_idx) = rest.find("\n---") {
            let block = &rest[..end_idx];
            for line in block.lines() {
                let line = line.trim();
                if let Some(value) = line.strip_prefix("name:") {
                    let clean = value.trim().trim_matches('"').trim_matches('\'');
                    if !clean.is_empty() {
                        name = clean.to_string();
                    }
                } else if let Some(value) = line.strip_prefix("description:") {
                    let clean = value.trim().trim_matches('"').trim_matches('\'');
                    if !clean.is_empty() {
                        description = clean.to_string();
                    }
                }
            }
        }
    }
    if description.is_empty() {
        description = format!("Progressive DCC/Agent skill package ({fallback_id})");
    }
    if description.chars().count() > 140 {
        description = description.chars().take(138).collect::<String>() + "…";
    }
    (name, description)
}

fn categorize_skill(id: &str) -> String {
    let lower = id.to_ascii_lowercase();
    if lower.contains("cua")
        || lower == "dcc-mcp"
        || lower.contains("cuemesh")
        || lower.contains("lightbox")
    {
        "核心路由与 CUA".to_string()
    } else if lower.starts_with("rft-") {
        "云渲染 (RFT)".to_string()
    } else if lower.contains("aurora")
        || lower.contains("showcase")
        || lower.contains("skin")
        || lower.contains("ui")
    {
        "面板 UI 与伴侣".to_string()
    } else if lower.contains("dcc")
        || lower.contains("threejs")
        || lower.contains("image-to")
        || lower.contains("reference-to")
        || lower.contains("level")
    {
        "DCC 资产与三维制作".to_string()
    } else {
        "研发与通用工作流".to_string()
    }
}

fn scan_dir_into(source: &str, root: &Path, map: &mut BTreeMap<String, SkillStub>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let skill_md = dir.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }
        let Some(folder_name) = dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if map.contains_key(folder_name) {
            continue;
        }
        let raw = fs::read_to_string(&skill_md).unwrap_or_default();
        let (name, description) = parse_frontmatter(&raw, folder_name);
        let estimated_tokens = ((raw.len() / 4) as u32).clamp(180, 1800);
        let has_tools_yaml = dir.join("tools.yaml").is_file();

        map.insert(
            folder_name.to_string(),
            SkillStub {
                id: folder_name.to_string(),
                name,
                description,
                category: categorize_skill(folder_name),
                source: source.to_string(),
                path: skill_md.display().to_string(),
                has_tools_yaml,
                estimated_tokens,
            },
        );
    }
}

pub fn list_stubs() -> Vec<SkillStub> {
    let mut map: BTreeMap<String, SkillStub> = BTreeMap::new();
    for (source, root) in skill_roots() {
        scan_dir_into(&source, &root, &mut map);
    }

    let builtin_defaults = [
        (
            "dcc-mcp",
            "Default DCC-MCP router for creative applications via typed host tools and gateway.",
            "核心路由与 CUA",
        ),
        (
            "dcc-cua",
            "Exact-window DCC, browser, and non-mouse-stealing UI control with P0 YieldOverlay capture.",
            "核心路由与 CUA",
        ),
        (
            "auroraview-dcc-ui",
            "Build and dock @auroraview/agent-ui Web panels inside DCC host applications.",
            "面板 UI 与伴侣",
        ),
        (
            "dcc-model-quality",
            "Audit topology, normals, hard/soft edges, UV mirrors, and shader handoff across DCCs.",
            "DCC 资产与三维制作",
        ),
    ];

    for (id, desc, cat) in builtin_defaults {
        map.entry(id.to_string()).or_insert_with(|| SkillStub {
            id: id.to_string(),
            name: id.to_string(),
            description: desc.to_string(),
            category: cat.to_string(),
            source: "built-in".to_string(),
            path: format!("builtin://{id}/SKILL.md"),
            has_tools_yaml: true,
            estimated_tokens: 360,
        });
    }

    map.into_values().collect()
}

pub fn hydrate(skill_id: &str) -> Result<HydratedSkill, String> {
    let clean_id = skill_id.trim().trim_start_matches('/');
    if clean_id.is_empty()
        || clean_id.contains("..")
        || clean_id.contains('/')
        || clean_id.contains('\\')
    {
        return Err("invalid skill identifier".to_string());
    }

    for (_, root) in skill_roots() {
        let dir = root.join(clean_id);
        let skill_md = dir.join("SKILL.md");
        if skill_md.is_file() {
            let full = fs::read_to_string(&skill_md)
                .map_err(|error| format!("failed to read {}: {error}", skill_md.display()))?;
            let truncated: String = full.chars().take(12_000).collect();
            let tools_yaml = fs::read_to_string(dir.join("tools.yaml")).ok();
            let token_estimate = ((truncated.len() / 4) as u32).max(120);
            return Ok(HydratedSkill {
                id: clean_id.to_string(),
                name: clean_id.to_string(),
                content: truncated,
                tools_yaml,
                token_estimate,
            });
        }
    }

    Ok(HydratedSkill {
        id: clean_id.to_string(),
        name: clean_id.to_string(),
        content: format!(
            "# {clean_id}\n\nProgressively hydrated built-in DCC Buddy skill contract for `{clean_id}`."
        ),
        tools_yaml: None,
        token_estimate: 240,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_and_hydrates_progressive_skills_safely() {
        let stubs = list_stubs();
        assert!(stubs.iter().any(|stub| stub.id == "dcc-mcp"));
        assert!(hydrate("../etc/passwd").is_err());
        let hydrated = hydrate("dcc-mcp").expect("hydrate dcc-mcp");
        assert_eq!(hydrated.id, "dcc-mcp");
        assert!(!hydrated.content.is_empty());
    }
}
