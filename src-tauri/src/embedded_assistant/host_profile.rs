//! Read-only tool contracts for the embedded Assistant's supported hosts.

pub(super) struct HostProfile {
    pub skill: &'static str,
    pub label: &'static str,
    pub scene_info: &'static str,
    pub scene_objects: Option<&'static str>,
}

pub(super) struct SceneSummaryProfile {
    pub name_field: &'static str,
    pub count_field: &'static str,
    pub entity_label: &'static str,
}

pub(super) fn scene_summary(dcc_type: &str) -> Option<SceneSummaryProfile> {
    let (name_field, count_field, entity_label) = match dcc_type {
        "houdini" => ("hip_file", "obj_node_count", "/obj nodes"),
        "3dsmax" => ("scene_name", "node_count", "scene nodes"),
        "unreal" => ("level_name", "actor_count", "Actors"),
        _ => return None,
    };
    Some(SceneSummaryProfile {
        name_field,
        count_field,
        entity_label,
    })
}

pub(super) fn for_host(dcc_type: &str) -> Option<HostProfile> {
    let (skill, label, scene_info, scene_objects) = match dcc_type {
        "maya" => (
            "maya-scene",
            "Maya scene",
            "maya_scene__get_session_info",
            Some("maya_scene__list_objects"),
        ),
        "houdini" => (
            "houdini-scene",
            "Houdini HIP scene",
            "houdini_scene__get_scene_info",
            Some("houdini_scene__list_obj_nodes"),
        ),
        "3dsmax" => (
            "3dsmax-scene",
            "3ds Max scene",
            "3dsmax_scene__get_scene_info",
            Some("3dsmax_scene__list_scene_nodes"),
        ),
        "unreal" => (
            "unreal-level",
            "Unreal level",
            "unreal_level__get_level_info",
            None,
        ),
        "blender" => (
            "blender-scene",
            "Blender scene",
            "blender_scene__get_session_info",
            Some("blender_scene__list_objects"),
        ),
        _ => return None,
    };
    Some(HostProfile {
        skill,
        label,
        scene_info,
        scene_objects,
    })
}
