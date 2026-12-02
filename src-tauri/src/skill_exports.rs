use serde::Deserialize;
use std::{fs, path::Path};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkillDraft {
    name: String,
    description: String,
    instructions: String,
}

#[tauri::command]
pub async fn export_agent_skill<R: Runtime>(
    app: AppHandle<R>,
    draft: SkillDraft,
) -> Result<String, String> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || export(&downloads, draft))
        .await
        .map_err(|error| error.to_string())?
}

fn export(downloads: &Path, draft: SkillDraft) -> Result<String, String> {
    let name = draft.name.trim();
    let description = draft.description.trim();
    let instructions = draft.instructions.trim();
    if !valid_name(name)
        || description.is_empty()
        || description.chars().count() > 1024
        || instructions.is_empty()
        || draft.instructions.len() > 65536
    {
        return Err("The Skill name, description, or instructions are invalid.".into());
    }
    let description = serde_json::to_string(description).map_err(|error| error.to_string())?;
    let content = format!("---\nname: {name}\ndescription: {description}\n---\n\n{instructions}\n");
    let destination = downloads.join(name);
    fs::create_dir(&destination).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "A folder with this name already exists in Downloads. Choose another Skill name.".into()
        } else {
            format!("Could not create the Skill folder: {error}")
        }
    })?;
    let file = destination.join("SKILL.md");
    let result = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&file);
    let mut opened = match result {
        Ok(opened) => opened,
        Err(error) => {
            let _ = fs::remove_dir(&destination);
            return Err(format!("Could not create SKILL.md: {error}"));
        }
    };
    use std::io::Write;
    if let Err(error) = opened.write_all(content.as_bytes()) {
        drop(opened);
        let _ = fs::remove_file(&file);
        let _ = fs::remove_dir(&destination);
        return Err(format!("Could not write SKILL.md: {error}"));
    }
    Ok(file.to_string_lossy().into_owned())
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
        && !matches!(name, "con" | "prn" | "aux" | "nul")
        && !(name.len() == 4
            && (name.starts_with("com") || name.starts_with("lpt"))
            && name.as_bytes()[3].is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::{export, fs, SkillDraft};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn writes_a_skill_folder_without_overwriting_or_escaping_downloads() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let downloads = std::env::temp_dir().join(format!("dcc-desktop-skill-{nonce}"));
        fs::create_dir(&downloads).unwrap();
        let draft = |name: &str, instructions: &str| SkillDraft {
            name: name.into(),
            description: "Check a Maya scene: inspection only.".into(),
            instructions: instructions.into(),
        };
        let path = export(&downloads, draft("maya-inspect", "Read the scene.")).unwrap();
        assert_eq!(
            std::path::Path::new(&path),
            downloads.join("maya-inspect").join("SKILL.md")
        );
        assert!(export(&downloads, draft("maya-inspect", "Different text")).is_err());
        assert!(export(&downloads, draft("../outside", "Read the scene.")).is_err());
        assert!(export(&downloads, draft("con", "Read the scene.")).is_err());
        let content = fs::read_to_string(path).unwrap();
        assert_eq!(content, "---\nname: maya-inspect\ndescription: \"Check a Maya scene: inspection only.\"\n---\n\nRead the scene.\n");
        assert_eq!(fs::read_dir(&downloads).unwrap().count(), 1);
        fs::remove_dir_all(downloads).unwrap();
    }
}
