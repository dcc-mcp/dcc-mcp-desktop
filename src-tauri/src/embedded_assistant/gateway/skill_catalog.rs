//! Live skill discovery, explicit loading and verified read-only execution.
use super::super::{
    catalog::{Catalog, State},
    skill_reads::Read,
    Failure,
};
use super::Scope;
use reqwest::Method;
use serde_json::{json, Value};
use uuid::Uuid;

impl Scope {
    pub(in super::super) async fn skill_catalog(&self) -> Result<Catalog, Failure> {
        let app = &self.instance.dcc_type;
        let id = self.instance.instance_id.to_string();
        let mut catalog = Catalog::default();
        self.resolve().await?;
        loop {
            self.authorize()?;
            let (status, page) = self
                .gateway
                .request(
                    Method::POST,
                    "/v1/list_skills",
                    Some(catalog.query(app, &id)),
                    None,
                )
                .await?;
            self.authorize()?;
            if !status.is_success() {
                return Err(Failure::GatewayUnavailable);
            }
            if !catalog
                .append(app, &id, &page)
                .map_err(|_| Failure::GatewayUnavailable)?
            {
                break;
            }
        }
        self.resolve().await?;
        Ok(catalog)
    }

    async fn load_requested(&self, skill: &str) -> Result<(), Failure> {
        let app = &self.instance.dcc_type;
        let id = self.instance.instance_id.to_string();
        match self.skill_catalog().await?.state(skill) {
            Some(State::Loaded) => return Ok(()),
            Some(State::Discovered) => {}
            _ => return Err(Failure::SkillUnavailable),
        }
        self.resolve().await?;
        let (status, reply) = self.gateway.request(Method::POST, "/v1/load_skill", Some(json!({
            "instance_id": id, "dcc_type": app, "skill_name": skill, "response_format": "json"
        })), None).await?;
        self.authorize()?;
        if !status.is_success()
            || reply["instance_id"] != id
            || reply["dcc_type"] != *app
            || reply["skill_name"] != skill
            || reply["loaded"] != true
            || reply["partial"] != false
        {
            return Err(Failure::SkillUnavailable);
        }
        // The load receipt is not an execution grant. Re-read the same launch.
        if self.skill_catalog().await?.state(skill) != Some(State::Loaded) {
            return Err(Failure::SkillUnavailable);
        }
        Ok(())
    }

    pub(in super::super) async fn read_selected(
        &self,
        read: Read,
    ) -> Result<(Uuid, Value), Failure> {
        let host = &self.instance.dcc_type;
        let id = self.instance.instance_id.to_string();
        let tool = read.tool;
        if !super::super::skill_reads::allowed_tool(host, tool) {
            return Err(Failure::Unauthorized);
        }
        self.load_requested(read.skill).await?;
        let (status, result) = self.gateway.request(Method::POST, "/v1/search", Some(json!({
            "instance_id":id, "dcc_type":host, "query":tool, "limit":16, "response_format":"json"
        })), None).await?;
        self.authorize()?;
        let hits = result["hits"]
            .as_array()
            .filter(|_| status.is_success())
            .ok_or(Failure::SkillUnavailable)?;
        let full = self.full_slug(tool);
        let short = format!("{}{tool}", self.slug_prefix());
        let mut matches = hits.iter().filter(|row| row["backend_tool"] == tool);
        let hit = matches.next().ok_or(Failure::SkillUnavailable)?;
        if matches.next().is_some()
            || hit["instance_id"] != id
            || hit["dcc_type"] != *host
            || hit["skill_name"] != read.skill
            || (hit["tool_slug"] != full && hit["tool_slug"] != short)
            || hit["metadata"]["risk"] != "read-only"
            || hit["callable"] != true
            || hit["loaded"] != true
        {
            return Err(Failure::SkillUnavailable);
        }
        self.resolve().await?;
        let (status, output, request) = self.call_with_id(&full, json!({})).await?;
        if !status.is_success() || output["output"]["success"] != true {
            return Err(Failure::SkillUnavailable);
        }
        Ok((request, read.project(&output["output"]["context"])?))
    }
}
