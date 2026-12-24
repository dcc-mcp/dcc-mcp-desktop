//! CPU evidence view generation shared by all DCC hosts.
//!
//! The caller validates and supplies a private `serde_json::Value`. This module
//! never opens DCC, files, network sockets, or GUI surfaces. It emits one PNG
//! sheet and metadata with no raw geometry, base64, scene names, or free-form
//! strings.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use image::{ImageBuffer, Rgba};
use serde_json::{json, Map, Value};

const SCHEMA: &str = "dcc-mesh-evidence-v1";
const VERTEX_BYTES: usize = 12;
const TRIANGLE_BYTES: usize = 12;
const MAX_VERTICES: usize = 16_384;
const MAX_TRIANGLES: usize = 32_768;
const MAX_VIEWPORT_DIMENSION: u32 = 384;
const MAX_VIEWPORT_BYTES: usize = 384 * 1024;
const MAX_PNG_BYTES: usize = 1024 * 1024;
const CELL: u32 = 192;
const GAP: u32 = 8;
const COLS: u32 = 4;
const ROWS: u32 = 2;
const SHEET_WIDTH: u32 = COLS * CELL + (COLS - 1) * GAP;
const SHEET_HEIGHT: u32 = ROWS * CELL + GAP;
const BACKGROUND: [u8; 4] = [18, 21, 25, 255];
const FRAME: [u8; 4] = [48, 57, 68, 255];
const FOREGROUND: [u8; 4] = [196, 205, 214, 255];

#[derive(Clone, Copy)]
struct Vertex {
    x: f32,
    y: f32,
    z: f32,
}

#[derive(Clone, Copy)]
struct Triangle {
    a: usize,
    b: usize,
    c: usize,
}

#[derive(Clone, Copy)]
struct Basis {
    right: Vertex,
    up: Vertex,
    toward_viewer: Vertex,
}

fn field<'a>(value: &'a Value, name: &str) -> Result<&'a Value, String> {
    value
        .get(name)
        .ok_or_else(|| format!("missing field: {}", name))
}

fn string<'a>(value: &'a Value, name: &str) -> Result<&'a str, String> {
    field(value, name)?
        .as_str()
        .ok_or_else(|| format!("field is not a string: {}", name))
}

fn finite(value: f32) -> bool {
    value.is_finite()
}

fn dot(left: Vertex, right: Vertex) -> f32 {
    left.x * right.x + left.y * right.y + left.z * right.z
}

fn cross(left: Vertex, right: Vertex) -> Vertex {
    Vertex {
        x: left.y * right.z - left.z * right.y,
        y: left.z * right.x - left.x * right.z,
        z: left.x * right.y - left.y * right.x,
    }
}

fn unit(vector: Vertex) -> Result<Vertex, String> {
    let length = dot(vector, vector).sqrt();
    if !finite(length) || length < 1e-9 {
        return Err("degenerate direction".to_string());
    }
    Ok(Vertex {
        x: vector.x / length,
        y: vector.y / length,
        z: vector.z / length,
    })
}

type Mesh = (Vec<Vertex>, Vec<Triangle>);

fn read_mesh(context: &Value) -> Result<Option<Mesh>, String> {
    let mesh = match context.get("mesh") {
        None | Some(Value::Null) => return Ok(None),
        Some(value) => value,
    };
    if string(mesh, "encoding")? != "f32le-u32le" {
        return Err("unsupported mesh encoding".to_string());
    }
    let vertex_count = field(mesh, "vertex_count")?
        .as_u64()
        .ok_or_else(|| "invalid vertex_count".to_string())?;
    let triangle_count = field(mesh, "triangle_count")?
        .as_u64()
        .ok_or_else(|| "invalid triangle_count".to_string())?;
    if vertex_count == 0
        || vertex_count > MAX_VERTICES as u64
        || triangle_count == 0
        || triangle_count > MAX_TRIANGLES as u64
    {
        return Err("mesh counts outside evidence budget".to_string());
    }
    let positions = BASE64
        .decode(string(mesh, "positions")?)
        .map_err(|_| "invalid positions base64".to_string())?;
    let triangles = BASE64
        .decode(string(mesh, "triangles")?)
        .map_err(|_| "invalid triangles base64".to_string())?;
    let expected_positions = vertex_count
        .checked_mul(12)
        .ok_or_else(|| "position size overflow".to_string())? as usize;
    let expected_triangles = triangle_count
        .checked_mul(12)
        .ok_or_else(|| "triangle size overflow".to_string())? as usize;
    if positions.len() != expected_positions || triangles.len() != expected_triangles {
        return Err("mesh payload length mismatch".to_string());
    }
    let mut vertices = Vec::with_capacity(vertex_count as usize);
    for chunk in positions.as_chunks::<VERTEX_BYTES>().0 {
        let vertex = Vertex {
            x: f32::from_le_bytes(chunk[..4].try_into().unwrap()),
            y: f32::from_le_bytes(chunk[4..8].try_into().unwrap()),
            z: f32::from_le_bytes(chunk[8..12].try_into().unwrap()),
        };
        if !finite(vertex.x) || !finite(vertex.y) || !finite(vertex.z) {
            return Err("non-finite vertex".to_string());
        }
        vertices.push(vertex);
    }
    let mut indices = Vec::with_capacity(triangle_count as usize);
    for chunk in triangles.as_chunks::<TRIANGLE_BYTES>().0 {
        let mut index = [0usize; 3];
        for (slot, value) in index.iter_mut().zip(chunks_to_u32(chunk)) {
            let number = value as usize;
            if number >= vertices.len() {
                return Err("triangle index outside mesh".to_string());
            }
            *slot = number;
        }
        indices.push(Triangle {
            a: index[0],
            b: index[1],
            c: index[2],
        });
    }
    Ok(Some((vertices, indices)))
}

fn chunks_to_u32(chunk: &[u8]) -> [u32; 3] {
    [
        u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]),
        u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]),
        u32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]),
    ]
}

const ANGLES: [&str; 7] = [
    "front",
    "back",
    "left",
    "right",
    "top",
    "bottom",
    "three_quarter",
];

fn basis(kind: &str, z_up: bool) -> Result<Basis, String> {
    let x = Vertex {
        x: 1.0,
        y: 0.0,
        z: 0.0,
    };
    let y = Vertex {
        x: 0.0,
        y: 1.0,
        z: 0.0,
    };
    let z = Vertex {
        x: 0.0,
        y: 0.0,
        z: 1.0,
    };
    let neg = |p: Vertex| Vertex {
        x: -p.x,
        y: -p.y,
        z: -p.z,
    };
    let (up, front) = if z_up { (z, neg(y)) } else { (y, z) };
    let (toward_viewer, roll) = match kind {
        "front" => (front, up),
        "back" => (neg(front), up),
        "left" => (neg(x), up),
        "right" => (x, up),
        "top" => (up, neg(front)),
        "bottom" => (neg(up), front),
        "three_quarter" => (
            unit(Vertex {
                x: 1.0,
                y: if z_up { -1.0 } else { 0.72 },
                z: if z_up { 0.72 } else { 1.0 },
            })?,
            up,
        ),
        _ => return Err("unknown projection".into()),
    };
    let right = unit(cross(roll, toward_viewer))?;
    Ok(Basis {
        right,
        up: cross(toward_viewer, right),
        toward_viewer,
    })
}

fn common_scale(vertices: &[Vertex], z_up: bool) -> Result<f32, String> {
    let mut extent = 0.0_f32;
    for angle in ANGLES {
        let (a, b, c, d, _, _) = bounds(vertices, &basis(angle, z_up)?);
        extent = extent.max(b - a).max(d - c);
    }
    if !extent.is_finite() || extent < 1e-9 {
        return Err("degenerate geometry".into());
    }
    Ok((CELL - 46) as f32 / extent)
}

fn bounds(vertices: &[Vertex], basis: &Basis) -> (f32, f32, f32, f32, f32, f32) {
    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    for vertex in vertices {
        let x = dot(*vertex, basis.right);
        let y = dot(*vertex, basis.up);
        let z = dot(*vertex, basis.toward_viewer);
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
        min_z = min_z.min(z);
        max_z = max_z.max(z);
    }
    (min_x, max_x, min_y, max_y, min_z, max_z)
}

fn shade(normal: Vertex, light: Vertex) -> u8 {
    let facing = dot(normal, light).abs().clamp(0.0, 1.0);
    let value = 58.0 + facing * 174.0;
    value.round().clamp(0.0, 255.0) as u8
}

fn mix(foreground: [u8; 4], intensity: u8) -> [u8; 4] {
    let scale = intensity as u32;
    [
        ((foreground[0] as u32 * scale) / 255) as u8,
        ((foreground[1] as u32 * scale) / 255) as u8,
        ((foreground[2] as u32 * scale) / 255) as u8,
        255,
    ]
}

#[derive(Clone, Copy)]
struct Projected {
    x: f32,
    y: f32,
    depth: f32,
}

#[allow(clippy::too_many_arguments)]
fn project(
    vertices: &[Vertex],
    basis: &Basis,
    scale: f32,
    center_x: f32,
    center_y: f32,
    min_x: f32,
    min_y: f32,
    max_depth: f32,
) -> Vec<Projected> {
    vertices
        .iter()
        .map(|vertex| Projected {
            x: ((dot(*vertex, basis.right) - min_x) * scale + center_x)
                .clamp(1.0, CELL as f32 - 2.0),
            y: (center_y - (dot(*vertex, basis.up) - min_y) * scale).clamp(1.0, CELL as f32 - 2.0),
            depth: max_depth - dot(*vertex, basis.toward_viewer),
        })
        .collect()
}

fn draw_triangle(
    canvas: &mut ImageBuffer<Rgba<u8>, Vec<u8>>,
    z_buffer: &mut [f32],
    origin_x: u32,
    origin_y: u32,
    points: [Projected; 3],
    color: [u8; 4],
) {
    let min_x = points
        .iter()
        .map(|p| p.x)
        .fold(f32::INFINITY, f32::min)
        .floor() as i32;
    let max_x = points
        .iter()
        .map(|p| p.x)
        .fold(f32::NEG_INFINITY, f32::max)
        .ceil() as i32;
    let min_y = points
        .iter()
        .map(|p| p.y)
        .fold(f32::INFINITY, f32::min)
        .floor() as i32;
    let max_y = points
        .iter()
        .map(|p| p.y)
        .fold(f32::NEG_INFINITY, f32::max)
        .ceil() as i32;
    let area = edge(points[0], points[1], points[2]);
    if !finite(area) || area.abs() < 1e-6 {
        return;
    }
    for py in min_y.max(0)..=max_y.min(CELL as i32 - 1) {
        for px in min_x.max(0)..=max_x.min(CELL as i32 - 1) {
            let sample = Projected {
                x: px as f32 + 0.5,
                y: py as f32 + 0.5,
                depth: 0.0,
            };
            let first = edge(points[0], points[1], sample) / area;
            let second = edge(points[1], points[2], sample) / area;
            let third = edge(points[2], points[0], sample) / area;
            if first < -1e-5 || second < -1e-5 || third < -1e-5 {
                continue;
            }
            // The edge from A to B carries C's barycentric weight.
            let depth =
                points[0].depth * second + points[1].depth * third + points[2].depth * first;
            let offset = (py as usize) * CELL as usize + px as usize;
            if depth >= z_buffer[offset] {
                continue;
            }
            z_buffer[offset] = depth;
            canvas.put_pixel(origin_x + px as u32, origin_y + py as u32, Rgba(color));
        }
    }
}

fn edge(first: Projected, second: Projected, point: Projected) -> f32 {
    (second.x - first.x) * (point.y - first.y) - (second.y - first.y) * (point.x - first.x)
}

fn draw_cell(canvas: &mut ImageBuffer<Rgba<u8>, Vec<u8>>, origin_x: u32, origin_y: u32) {
    for y in 0..CELL {
        for x in 0..CELL {
            let color = if x == 0 || y == 0 || x + 1 == CELL || y + 1 == CELL {
                FRAME
            } else {
                BACKGROUND
            };
            canvas.put_pixel(origin_x + x, origin_y + y, Rgba(color));
        }
    }
}

// Fixed bitmap labels keep the evidence legible on a headless worker.
// This avoids a system font dependency and never renders project-provided text.
fn label(canvas: &mut ImageBuffer<Rgba<u8>, Vec<u8>>, slot: usize, title: &str) {
    let left = (slot as u32 % COLS) * (CELL + GAP) + 9;
    let top = (slot as u32 / COLS) * (CELL + GAP) + 9;
    for (i, c) in title.bytes().enumerate() {
        let rows: [u8; 7] = match c {
            b'A' => [14, 17, 17, 31, 17, 17, 17],
            b'B' => [30, 17, 17, 30, 17, 17, 30],
            b'C' => [15, 16, 16, 16, 16, 16, 15],
            b'E' => [31, 16, 16, 30, 16, 16, 31],
            b'F' => [31, 16, 16, 30, 16, 16, 16],
            b'G' => [15, 16, 16, 23, 17, 17, 14],
            b'H' => [17, 17, 17, 31, 17, 17, 17],
            b'I' => [14, 4, 4, 4, 4, 4, 14],
            b'K' => [17, 18, 20, 24, 20, 18, 17],
            b'L' => [16, 16, 16, 16, 16, 16, 31],
            b'M' => [17, 27, 21, 21, 17, 17, 17],
            b'N' => [17, 25, 25, 21, 19, 19, 17],
            b'O' => [14, 17, 17, 17, 17, 17, 14],
            b'P' => [30, 17, 17, 30, 16, 16, 16],
            b'R' => [30, 17, 17, 30, 20, 18, 17],
            b'T' => [31, 4, 4, 4, 4, 4, 4],
            b'V' => [17, 17, 17, 17, 17, 10, 4],
            b'W' => [17, 17, 17, 21, 21, 21, 10],
            b'3' => [30, 1, 1, 14, 1, 1, 30],
            b'4' => [2, 6, 10, 18, 31, 2, 2],
            b'/' => [1, 1, 2, 4, 8, 16, 16],
            _ => [0; 7],
        };
        for (y, bits) in rows.into_iter().enumerate() {
            for x in 0..5 {
                if bits & (16 >> x) == 0 {
                    continue;
                }
                for dy in 0..2 {
                    for dx in 0..2 {
                        canvas.put_pixel(
                            left + i as u32 * 12 + x * 2 + dx,
                            top + y as u32 * 2 + dy,
                            Rgba(FOREGROUND),
                        );
                    }
                }
            }
        }
    }
}

struct ProjectionBudget {
    scale: f32,
    remaining: usize,
}

fn projection(
    canvas: &mut ImageBuffer<Rgba<u8>, Vec<u8>>,
    slot: usize,
    kind: &str,
    z_up: bool,
    vertices: &[Vertex],
    triangles: &[Triangle],
    budget: &mut ProjectionBudget,
) -> Result<Value, String> {
    let column = (slot % COLS as usize) as u32;
    let row = (slot / COLS as usize) as u32;
    let origin_x = column * (CELL + GAP);
    let origin_y = row * (CELL + GAP);
    draw_cell(canvas, origin_x, origin_y);
    let basis = basis(kind, z_up)?;
    let (min_x, max_x, min_y, max_y, _min_z, max_z) = bounds(vertices, &basis);
    let extent_x = max_x - min_x;
    let extent_y = max_y - min_y;
    let scale = budget.scale;
    let center_x = CELL as f32 / 2.0;
    let center_y = CELL as f32 / 2.0 + 10.0;
    let projected = project(
        vertices,
        &basis,
        scale,
        center_x,
        center_y,
        min_x + extent_x / 2.0,
        min_y + extent_y / 2.0,
        max_z,
    );
    let mut z_buffer = vec![f32::INFINITY; CELL as usize * CELL as usize];
    let light = if z_up {
        unit(Vertex {
            x: 0.28,
            y: -0.54,
            z: 0.81,
        })?
    } else {
        unit(Vertex {
            x: 0.28,
            y: 0.81,
            z: 0.54,
        })?
    };
    for triangle in triangles {
        let first = vertices[triangle.a];
        let second = vertices[triangle.b];
        let third = vertices[triangle.c];
        let normal = match unit(cross(
            Vertex {
                x: second.x - first.x,
                y: second.y - first.y,
                z: second.z - first.z,
            },
            Vertex {
                x: third.x - first.x,
                y: third.y - first.y,
                z: third.z - first.z,
            },
        )) {
            Ok(normal) => normal,
            Err(_) => continue,
        };
        let points = [
            projected[triangle.a],
            projected[triangle.b],
            projected[triangle.c],
        ];
        let span = |a: f32, b: f32, c: f32| {
            (a.max(b).max(c).ceil() - a.min(b).min(c).floor()) as usize + 1
        };
        let samples = span(points[0].x, points[1].x, points[2].x)
            * span(points[0].y, points[1].y, points[2].y);
        budget.remaining = budget
            .remaining
            .checked_sub(samples)
            .ok_or("projection sample limit")?;
        let intensity = shade(normal, light);
        let tone = mix(FOREGROUND, intensity);
        draw_triangle(
            canvas,
            &mut z_buffer,
            origin_x,
            origin_y,
            [
                projected[triangle.a],
                projected[triangle.b],
                projected[triangle.c],
            ],
            tone,
        );
    }
    label(
        canvas,
        slot,
        &if kind == "three_quarter" {
            String::from("3/4")
        } else {
            kind.to_ascii_uppercase()
        },
    );
    Ok(json!({
        "kind": "geometry_projection",
        "view": kind,
        "toward_viewer":[basis.toward_viewer.x,basis.toward_viewer.y,basis.toward_viewer.z],
        "pixels_per_unit":scale,
        "normalized_rect": normalized_rect(slot),
    }))
}

fn normalized_rect(slot: usize) -> [f32; 4] {
    let column = (slot % COLS as usize) as f32;
    let row = (slot / COLS as usize) as f32;
    [
        (column * (CELL + GAP) as f32) / SHEET_WIDTH as f32,
        (row * (CELL + GAP) as f32) / SHEET_HEIGHT as f32,
        ((column + 1.0) * CELL as f32 + column * GAP as f32) / SHEET_WIDTH as f32,
        ((row + 1.0) * CELL as f32 + row * GAP as f32) / SHEET_HEIGHT as f32,
    ]
}

fn read_viewport(context: &Value, unavailable: &[String]) -> Result<Option<Vec<u8>>, String> {
    let viewport = match context.get("viewport") {
        None | Some(Value::Null) => return Ok(None),
        Some(value) => value,
    };
    if string(viewport, "kind")? != "current_viewport" {
        return Err("unsupported viewport kind".to_string());
    }
    let width = field(viewport, "width")?
        .as_u64()
        .ok_or_else(|| "invalid viewport width".to_string())?;
    let height = field(viewport, "height")?
        .as_u64()
        .ok_or_else(|| "invalid viewport height".to_string())?;
    if width == 0
        || height == 0
        || width > MAX_VIEWPORT_DIMENSION as u64
        || height > MAX_VIEWPORT_DIMENSION as u64
    {
        return Err("viewport dimensions outside budget".to_string());
    }
    let encoded = string(viewport, "png")?;
    if encoded.len() > MAX_VIEWPORT_BYTES.div_ceil(3) * 4 {
        return Err("viewport payload outside budget".to_string());
    }
    let bytes = BASE64
        .decode(encoded)
        .map_err(|_| "invalid viewport base64".to_string())?;
    if bytes.len() > MAX_VIEWPORT_BYTES || bytes.len() > MAX_PNG_BYTES {
        return Err("viewport PNG outside budget".to_string());
    }
    if bytes.get(..8) != Some(b"\x89PNG\r\n\x1a\n")
        || bytes.get(12..16) != Some(b"IHDR")
        || bytes.get(16..20) != Some(&(width as u32).to_be_bytes())
        || bytes.get(20..24) != Some(&(height as u32).to_be_bytes())
    {
        return Err("viewport PNG dimensions mismatch".into());
    }
    let decoder = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
        .map_err(|_| "invalid viewport PNG".to_string())?;
    if decoder.width() != width as u32 || decoder.height() != height as u32 {
        return Err("viewport dimensions disagree with PNG".to_string());
    }
    if unavailable
        .iter()
        .any(|item| item == "viewport_unavailable")
    {
        return Ok(None);
    }
    Ok(Some(bytes))
}

fn encode_png(canvas: &ImageBuffer<Rgba<u8>, Vec<u8>>) -> Result<Vec<u8>, String> {
    let mut output = std::io::Cursor::new(Vec::with_capacity(64 * 1024));
    canvas
        .write_to(&mut output, image::ImageFormat::Png)
        .map_err(|_| "PNG encoding failed".to_string())?;
    let bytes = output.into_inner();
    if bytes.len() > MAX_PNG_BYTES {
        return Err("evidence sheet exceeds PNG budget".to_string());
    }
    Ok(bytes)
}

fn unavailable(context: &Value) -> Result<Vec<String>, String> {
    match context.get("unavailable") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            let mut result = Vec::with_capacity(items.len());
            for item in items {
                let value = item
                    .as_str()
                    .ok_or_else(|| "invalid unavailable entry".to_string())?;
                if !matches!(
                    value,
                    "viewport_unavailable"
                        | "viewport_not_requested"
                        | "mesh_size_limit"
                        | "triangle_limit"
                ) {
                    return Err("unsupported unavailable reason".to_string());
                }
                if !result.contains(&value.to_string()) {
                    result.push(value.to_string());
                }
            }
            Ok(result)
        }
        _ => Err("invalid unavailable list".to_string()),
    }
}

/// Render a bounded evidence sheet. The returned metadata is a fresh,
/// whitelisted JSON object. It never echoes arbitrary input strings.
pub(super) fn render(context: &Value) -> Result<(Vec<u8>, Value), String> {
    if !context.is_object() || string(context, "schema")? != SCHEMA {
        return Err("unsupported evidence schema".to_string());
    }
    let up_axis = match string(field(context, "scene")?, "up_axis")? {
        "y" => "y",
        "z" => "z",
        _ => return Err("unsupported up_axis".to_string()),
    };
    let mut unavailable = unavailable(context)?;
    let mesh = read_mesh(context)?;
    let viewport = read_viewport(context, &unavailable)?;
    if mesh.is_none() && viewport.is_none() {
        return Err("no evidence payload".to_string());
    }
    let mut canvas = ImageBuffer::new(SHEET_WIDTH, SHEET_HEIGHT);
    for pixel in canvas.pixels_mut() {
        *pixel = Rgba(BACKGROUND);
    }
    let mut views = Vec::new();
    if let Some((vertices, triangles)) = mesh {
        let mut budget = ProjectionBudget {
            scale: common_scale(&vertices, up_axis == "z")?,
            remaining: 18_000_000,
        };
        for (slot, kind) in ANGLES.iter().enumerate() {
            views.push(projection(
                &mut canvas,
                slot,
                kind,
                up_axis == "z",
                &vertices,
                &triangles,
                &mut budget,
            )?);
        }
    } else {
        unavailable.push("geometry_unavailable".to_string());
    }
    let mut metadata = Map::new();
    let mut view_list = Vec::new();
    view_list.extend(views);
    draw_cell(&mut canvas, 3 * (CELL + GAP), CELL + GAP);
    label(
        &mut canvas,
        7,
        if viewport.is_some() {
            "VIEWPORT"
        } else {
            "NO VIEW"
        },
    );
    if let Some(bytes) = viewport {
        let slot = 7usize;
        let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
            .map_err(|_| "invalid viewport PNG".to_string())?;
        let scaled = image.thumbnail(CELL - 16, CELL - 40).to_rgba8();
        let origin_x = 3 * (CELL + GAP);
        let origin_y = CELL + GAP;
        let x0 = (CELL - scaled.width()) / 2;
        let y0 = 10 + (CELL - scaled.height()) / 2;
        for (x, y, pixel) in scaled.enumerate_pixels() {
            canvas.put_pixel(origin_x + x0 + x, origin_y + y0 + y, *pixel);
        }
        view_list.push(json!({
            "kind": "current_viewport",
            "view": "current_viewport",
            "normalized_rect": normalized_rect(slot),
            "source": "observed_viewport"
        }));
    } else if !unavailable
        .iter()
        .any(|item| item == "viewport_unavailable")
    {
        unavailable.push("viewport_unavailable".to_string());
    }
    unavailable.sort();
    metadata.insert("views".to_string(), Value::Array(view_list));
    metadata.insert(
        "unavailable".to_string(),
        Value::Array(unavailable.into_iter().map(Value::String).collect()),
    );
    metadata.insert("up_axis".to_string(), Value::String(up_axis.to_string()));
    Ok((encode_png(&canvas)?, Value::Object(metadata)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f32_bytes(values: &[f32]) -> String {
        let mut bytes = Vec::with_capacity(values.len() * 4);
        for value in values {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        BASE64.encode(bytes)
    }

    fn u32_bytes(values: &[u32]) -> String {
        let mut bytes = Vec::with_capacity(values.len() * 4);
        for value in values {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        BASE64.encode(bytes)
    }

    fn cube() -> Value {
        let positions = [
            -1.0, -1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0, -1.0, -1.0, -1.0, 1.0,
            1.0, -1.0, 1.0, 1.0, 1.0, 1.0, -1.0, 1.0, 1.0,
        ];
        let triangles = [
            0u32, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2,
            7, 6, 3, 0, 4, 3, 4, 7,
        ];
        json!({
            "schema": SCHEMA,
            "node": "|Props|Crate",
            "node_uuid": "11111111-2222-3333-4444-555555555555",
            "scene": {"file_basename":"scene.ma","frame":1.0,"up_axis":"y","linear_unit":"cm","modified":false},
            "mesh": {
                "encoding":"f32le-u32le",
                "positions": f32_bytes(&positions),
                "triangles": u32_bytes(&triangles),
                "vertex_count":8,
                "triangle_count":12
            }
        })
    }

    fn png_bytes(width: u32, height: u32) -> String {
        let image = ImageBuffer::<Rgba<u8>, Vec<u8>>::new(width, height);
        let mut output = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut output, image::ImageFormat::Png)
            .expect("fixture PNG");
        BASE64.encode(output.into_inner())
    }

    #[test]
    fn geometry_sheet_has_png_magic_and_whitelisted_metadata() {
        let (bytes, metadata) = render(&cube()).expect("render cube");
        assert_eq!(&bytes[0..8], b"\x89PNG\r\n\x1a\n");
        assert!(bytes.len() <= MAX_PNG_BYTES);
        let views = metadata["views"].as_array().expect("view array");
        assert_eq!(views.len(), 7);
        assert_eq!(views[0]["kind"], "geometry_projection");
        assert_eq!(views[0]["view"], "front");
        assert_eq!(views[6]["view"], "three_quarter");
        assert!(metadata["unavailable"].as_array().expect("unavailable")[0]
            .as_str()
            .expect("reason")
            .contains("viewport"));
        assert_eq!(metadata["up_axis"], "y");
        assert!(!metadata.to_string().contains("scene.ma"));
        assert!(!metadata.to_string().contains("Crate"));
    }

    #[test]
    fn z_up_uses_a_different_projection_basis() {
        let mut input = cube();
        input["scene"]["up_axis"] = json!("z");
        let (_, metadata) = render(&input).expect("z-up render");
        assert_eq!(metadata["up_axis"], "z");
        assert_eq!(metadata["views"][0]["view"], "front");
    }

    #[test]
    fn z_buffer_keeps_the_front_surface() {
        let front = Vertex {
            x: 0.0,
            y: 0.0,
            z: 1.0,
        };
        let back = Vertex {
            x: 0.0,
            y: 0.0,
            z: -1.0,
        };
        let basis = basis("front", false).expect("basis");
        assert!(dot(front, basis.toward_viewer) > dot(back, basis.toward_viewer));
        let mut canvas = ImageBuffer::new(SHEET_WIDTH, SHEET_HEIGHT);
        let mut buffer = vec![f32::INFINITY; CELL as usize * CELL as usize];
        draw_triangle(
            &mut canvas,
            &mut buffer,
            0,
            0,
            [
                Projected {
                    x: 10.0,
                    y: 10.0,
                    depth: 0.8,
                },
                Projected {
                    x: 90.0,
                    y: 10.0,
                    depth: 0.8,
                },
                Projected {
                    x: 10.0,
                    y: 90.0,
                    depth: 0.8,
                },
            ],
            [255, 0, 0, 255],
        );
        draw_triangle(
            &mut canvas,
            &mut buffer,
            0,
            0,
            [
                Projected {
                    x: 10.0,
                    y: 10.0,
                    depth: 0.2,
                },
                Projected {
                    x: 90.0,
                    y: 10.0,
                    depth: 0.2,
                },
                Projected {
                    x: 10.0,
                    y: 90.0,
                    depth: 0.2,
                },
            ],
            [0, 255, 0, 255],
        );
        assert_eq!(canvas.get_pixel(20, 20).0, [0, 255, 0, 255]);
    }

    #[test]
    fn projection_centers_and_preserves_aspect_ratio() {
        let vertices = [
            Vertex {
                x: -4.0,
                y: -1.0,
                z: 0.0,
            },
            Vertex {
                x: 4.0,
                y: -1.0,
                z: 0.0,
            },
            Vertex {
                x: 4.0,
                y: 1.0,
                z: 0.0,
            },
            Vertex {
                x: -4.0,
                y: 1.0,
                z: 0.0,
            },
        ];
        let _triangles = [Triangle { a: 0, b: 1, c: 2 }, Triangle { a: 0, b: 2, c: 3 }];
        let basis = basis("front", false).expect("basis");
        let (min_x, max_x, min_y, max_y, _, max_z) = bounds(&vertices, &basis);
        let scale = (CELL - 24) as f32 / (max_x - min_x).max(max_y - min_y);
        let projected = project(
            &vertices,
            &basis,
            scale,
            96.0,
            96.0,
            min_x + (max_x - min_x) / 2.0,
            min_y + (max_y - min_y) / 2.0,
            max_z,
        );
        let width = projected[1].x - projected[0].x;
        // Increasing world Y moves toward the top of the bitmap.
        let height = projected[1].y - projected[2].y;
        assert!(height > 0.0);
        assert!((width / height - 4.0).abs() < 0.01);
        assert!((projected[0].x + projected[1].x - 192.0).abs() < 0.01);
    }

    #[test]
    fn axes_are_right_handed_and_near_vertices_win_even_on_a_sloped_face() {
        for z_up in [false, true] {
            for angle in ANGLES {
                let camera = basis(angle, z_up).unwrap();
                assert!(
                    (dot(cross(camera.right, camera.up), camera.toward_viewer) - 1.0).abs() < 1e-5
                );
            }
        }
        let mut canvas = ImageBuffer::new(CELL, CELL);
        let mut depth = vec![f32::INFINITY; (CELL * CELL) as usize];
        let points = [
            Projected {
                x: 1.0,
                y: 1.0,
                depth: 0.0,
            },
            Projected {
                x: 101.0,
                y: 1.0,
                depth: 9.0,
            },
            Projected {
                x: 1.0,
                y: 101.0,
                depth: 9.0,
            },
        ];
        draw_triangle(&mut canvas, &mut depth, 0, 0, points, [28, 29, 30, 255]);
        assert!(depth[3 * CELL as usize + 3] < 1.0);
        assert!(depth[3 * CELL as usize + 91] > 8.0);
    }

    #[test]
    fn malformed_geometry_lengths_indices_and_finite_values_are_rejected() {
        let mut bad = cube();
        bad["mesh"]["positions"] = json!(BASE64.encode(b"short"));
        assert!(render(&bad).is_err());
        let mut bad = cube();
        bad["mesh"]["vertex_count"] = json!(7);
        assert!(render(&bad).is_err());
        let mut bad = cube();
        let mut indices = [0u32; 36];
        indices[0] = 99;
        bad["mesh"]["triangles"] = json!(u32_bytes(&indices));
        assert!(render(&bad).is_err());
        let mut bad = cube();
        let mut positions = [0.0f32; 24];
        positions[0] = f32::INFINITY;
        bad["mesh"]["positions"] = json!(f32_bytes(&positions));
        assert!(render(&bad).is_err());
        let mut bad = cube();
        bad["schema"] = json!("other");
        assert!(render(&bad).is_err());
    }

    #[test]
    fn viewport_is_marked_as_observed_and_follows_evidence_limits() {
        let mut input = cube();
        input["viewport"] = json!({
            "kind":"current_viewport",
            "png":png_bytes(32, 16),
            "width":32,
            "height":16,
            "camera":"persp"
        });
        let (_, metadata) = render(&input).expect("viewport sheet");
        let views = metadata["views"].as_array().expect("views");
        assert_eq!(views.len(), 8);
        assert_eq!(views[7]["kind"], "current_viewport");
        assert_eq!(views[7]["source"], "observed_viewport");
        assert!(!metadata.to_string().contains("persp"));
        let mut oversized = cube();
        oversized["viewport"] = json!({
            "kind":"current_viewport","png":png_bytes(512, 128),"width":512,"height":128
        });
        assert!(render(&oversized).is_err());
        let mut unavailable = cube();
        unavailable["unavailable"] = json!(["viewport_unavailable"]);
        let (_, metadata) = render(&unavailable).expect("no viewport");
        assert_eq!(metadata["views"].as_array().expect("views").len(), 7);
        assert!(metadata.to_string().contains("viewport_unavailable"));
    }

    #[test]
    fn mesh_or_viewport_alone_is_sufficient_and_empty_input_is_rejected() {
        let (_, metadata) = render(&cube()).expect("mesh only");
        assert_eq!(metadata["views"].as_array().expect("views").len(), 7);
        let viewport_only = json!({
            "schema": SCHEMA,
            "scene": {"up_axis":"z"},
            "viewport": {
                "kind":"current_viewport",
                "png":png_bytes(16, 8),
                "width":16,
                "height":8
            }
        });
        let (_, metadata) = render(&viewport_only).expect("viewport only");
        assert_eq!(metadata["views"].as_array().expect("views").len(), 1);
        assert!(metadata.to_string().contains("geometry_unavailable"));
        assert!(render(&json!({"schema":SCHEMA,"scene":{"up_axis":"y"}})).is_err());
    }

    #[test]
    fn arbitrary_scene_strings_never_reach_metadata() {
        let mut input = cube();
        input["scene"]["file_basename"] = json!("private-user-scene-name");
        input["node_uuid"] = json!("secret-like-token");
        let (_, metadata) = render(&input).expect("render");
        let serialized = metadata.to_string();
        assert!(!serialized.contains("private-user-scene-name"));
        assert!(!serialized.contains("secret-like-token"));
    }
}
