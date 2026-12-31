import { useEffect, useRef, useState } from 'react';
import { DocumentIcon, DownloadsIcon, PauseStreamIcon, PlayStreamIcon, SnapshotCameraIcon, ThemeSunIcon } from '@auroraview/icons/ui';
import {
  Box,
  Code2,
  Eye,
  FileCode2,
  Film,
  FolderOpen,
  Grid3x3,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Volume2,
  Zap,
} from 'lucide-react';
import type * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { DirectoryPreviewEntry, LoadedWorkspaceFile } from '../types/workbench';
import { resolveHtmlPreviewBinding } from '../lib/htmlPreviewSandbox';
import { LocalHtmlPreview } from './LocalHtmlPreview';
import { SourceFilePreview, sourceExtensions } from './viewport/SourceFilePreview';

interface ModelStats {
  meshes: number;
  vertices: number;
  triangles: number;
  clips: string[];
  durationSec: number;
  boundsText: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function inferDccOwnerFromExt(ext: string): { label: string; dccId: string } {
  const low = ext.toLowerCase();
  if (low === '.ma' || low === '.mb') return { label: 'Autodesk Maya', dccId: 'maya' };
  if (low === '.hip' || low === '.hiplc' || low === '.hipnc' || low === '.vdb')
    return { label: 'SideFX Houdini', dccId: 'houdini' };
  if (low === '.blend') return { label: 'Blender', dccId: 'blender' };
  if (low === '.uasset' || low === '.umap') return { label: 'Unreal Engine', dccId: 'unreal' };
  if (low === '.max') return { label: 'Autodesk 3ds Max', dccId: '3dsmax' };
  if (low === '.kra') return { label: 'Krita', dccId: 'krita' };
  if (low === '.psd') return { label: 'Adobe Photoshop', dccId: 'photoshop' };
  if (low === '.nk') return { label: 'Foundry Nuke', dccId: 'nuke' };
  if (low === '.c4d') return { label: 'Cinema 4D', dccId: 'c4d' };
  if (low.startsWith('.usd') || low === '.abc') return { label: 'OpenUSD / Alembic', dccId: 'maya' };
  return { label: 'DCC Pipeline Asset', dccId: 'maya' };
}

export function ThreeDModelSurface({
  file,
  onCaptureToChat,
  localOnly = false,
}: {
  file: LoadedWorkspaceFile;
  onCaptureToChat?: (dataUrl: string, label: string) => void;
  localOnly?: boolean;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const initialCamPosRef = useRef<THREE.Vector3 | null>(null);
  const initialTargetRef = useRef<THREE.Vector3 | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const axesRef = useRef<THREE.AxesHelper | null>(null);
  const rootObjRef = useRef<THREE.Object3D | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const activeActionRef = useRef<THREE.AnimationAction | null>(null);
  const clipsRef = useRef<THREE.AnimationClip[]>([]);
  const playingRef = useRef<boolean>(true);
  const turntableRef = useRef<boolean>(false);
  const speedRef = useRef<number>(1);
  const redrawRef = useRef<(() => void) | null>(null);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [turntable, setTurntable] = useState(false);
  const [animPlaying, setAnimPlaying] = useState(true);
  const [animSpeed, setAnimSpeed] = useState<number>(1);
  const [activeClipIdx, setActiveClipIdx] = useState(0);
  const [scrubTime, setScrubTime] = useState(0);
  const [stats, setStats] = useState<ModelStats>({
    meshes: 0,
    vertices: 0,
    triangles: 0,
    clips: [],
    durationSec: 0,
    boundsText: '—',
  });

  useEffect(() => {
    turntableRef.current = turntable;
    redrawRef.current?.();
  }, [turntable]);

  useEffect(() => {
    playingRef.current = animPlaying;
    redrawRef.current?.();
  }, [animPlaying]);

  useEffect(() => {
    speedRef.current = animSpeed;
  }, [animSpeed]);

  useEffect(() => {
    const root = rootObjRef.current;
    if (!root) return;
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (m && 'wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
        }
      }
    });
    redrawRef.current?.();
  }, [wireframe, loading]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
    if (axesRef.current) axesRef.current.visible = showGrid;
    redrawRef.current?.();
  }, [showGrid, loading]);

  useEffect(() => {
    const container = mountRef.current;
    const url = file.mediaUrl;
    if (!container || !url) return;

    let cancelled = false;
    let disposeViewport: (() => void) | null = null;
    setLoading(true);
    setErrorMsg(null);

    const initThreeViewport = async () => {
      const [THREE, { OrbitControls }] = await Promise.all([
        import('three'),
        import('three/examples/jsm/controls/OrbitControls.js'),
      ]);
      if (cancelled) return;

      const width = Math.max(320, container.clientWidth);
      const height = Math.max(260, container.clientHeight);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x121317);

      const camera = new THREE.PerspectiveCamera(42, width / height, 0.01, 10000);
      cameraRef.current = camera;

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: true,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
      } catch {
        setLoading(false);
        setErrorMsg('当前环境无法启动 WebGL，请检查图形加速设置。');
        return;
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.display = 'block';
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      container.innerHTML = '';
      container.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.07;
      controlsRef.current = controls;

      // Balanced 3-point studio lighting (guarantees PBR & Phong/Lambert meshes are always readable)
      const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x1e2028, 1.15);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(0xfffbeb, 1.85);
      keyLight.position.set(6, 10, 8);
      scene.add(keyLight);

      const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.75);
      fillLight.position.set(-8, 4, -6);
      scene.add(fillLight);

      const rimLight = new THREE.DirectionalLight(0xffffff, 0.65);
      rimLight.position.set(0, -6, -8);
      scene.add(rimLight);

      const defaultMat = new THREE.MeshStandardMaterial({
        color: 0xd4d4d8,
        roughness: 0.46,
        metalness: 0.12,
        side: THREE.DoubleSide,
      });

      const releaseObject = (root: THREE.Object3D) => {
        const materials = new Set<THREE.Material>();
        const textures = new Set<THREE.Texture>();
        const geometry = new Set<THREE.BufferGeometry>();
        root.traverse((node) => {
          if (!(node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points)) return;
          if (node.geometry) geometry.add(node.geometry);
          for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
            if (mat) materials.add(mat);
          }
          if (node instanceof THREE.SkinnedMesh) node.skeleton?.dispose();
        });
        for (const mat of materials) {
          for (const value of Object.values(mat)) {
            if (value instanceof THREE.Texture) textures.add(value);
          }
          mat.dispose();
        }
        for (const texture of textures) texture.dispose();
        for (const item of geometry) item.dispose();
      };
      const mountLoadedObject = (root: THREE.Object3D, animations: THREE.AnimationClip[] = []) => {
        if (cancelled) {
          releaseObject(root);
          return;
        }
        let meshCount = 0;
        let vertCount = 0;
        let triCount = 0;

        root.traverse((node) => {
          if ((node as THREE.Mesh).isMesh) {
            const mesh = node as THREE.Mesh;
            meshCount += 1;
            const geom = mesh.geometry;
            if (geom) {
              if (!geom.attributes.normal) {
                geom.computeVertexNormals();
              }
              const pos = geom.attributes.position;
              if (pos) vertCount += pos.count;
              if (geom.index) {
                triCount += Math.floor(geom.index.count / 3);
              } else if (pos) {
                triCount += Math.floor(pos.count / 3);
              }
            }
            if (!mesh.material) {
              mesh.material = defaultMat;
            }
          }
        });

        if (localOnly && (!meshCount || !vertCount)) {
          releaseObject(root);
          throw new Error('文件中没有可显示的网格。');
        }
        scene.add(root);
        rootObjRef.current = root;

        // Auto-frame bounding box across arbitrary DCC unit scales (millimeters, centimeters, meters)
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        if (!box.isEmpty()) {
          box.getSize(size);
          box.getCenter(center);
        } else {
          size.set(2, 2, 2);
        }
        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const gridSize = Number((maxDim * 2.5).toPrecision(2));
        const grid = new THREE.GridHelper(gridSize, 20, 0x3f3f46, 0x24252d);
        grid.position.y = box.isEmpty() ? 0 : box.min.y;
        scene.add(grid);
        gridRef.current = grid;

        const axes = new THREE.AxesHelper(maxDim * 0.65);
        axes.position.copy(center);
        axes.position.y = grid.position.y + maxDim * 0.002;
        scene.add(axes);
        axesRef.current = axes;

        const fovRad = (camera.fov * Math.PI) / 180;
        const dist = (maxDim / (2 * Math.tan(fovRad / 2))) * 1.65;
        camera.near = Math.max(0.0005, maxDim / 2000);
        camera.far = Math.max(500, maxDim * 120);
        camera.position.set(
          center.x + dist * 0.78,
          center.y + dist * 0.56,
          center.z + dist * 0.86,
        );
        camera.updateProjectionMatrix();

        controls.target.copy(center);
        controls.update();
        initialCamPosRef.current = camera.position.clone();
        initialTargetRef.current = center.clone();

        keyLight.position.set(center.x + maxDim * 2, center.y + maxDim * 3, center.z + maxDim * 2.4);
        fillLight.position.set(center.x - maxDim * 2.2, center.y + maxDim, center.z - maxDim * 2);

        // Skinned / Baked AnimationMixer setup (`threejs-gltf-loading` pattern)
        const validClips = animations.filter((c) => c && c.duration > 0);
        clipsRef.current = validClips;
        let dur = 0;
        if (validClips.length > 0) {
          const mixer = new THREE.AnimationMixer(root);
          mixerRef.current = mixer;
          const first = validClips[0];
          dur = first.duration;
          const action = mixer.clipAction(first);
          action.play();
          activeActionRef.current = action;
          setActiveClipIdx(0);
        }

        setStats({
          meshes: meshCount,
          vertices: vertCount,
          triangles: triCount,
          clips: validClips.map((c, idx) => c.name || `Clip ${idx + 1}`),
          durationSec: dur,
          boundsText: `${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)}`,
        });
        setLoading(false);
      };

      const loadAsset = async () => {
        const ext = file.ext.toLowerCase();
        try {
          const manager = localOnly
            ? (await import('./viewport/localModelResources')).localModelResources(url)
            : THREE.DefaultLoadingManager;
          if (ext === '.glb' || ext === '.gltf') {
            const [{ GLTFLoader }, { DRACOLoader }] = await Promise.all([
              import('three/examples/jsm/loaders/GLTFLoader.js'),
              import('three/examples/jsm/loaders/DRACOLoader.js'),
            ]);
            const gltfLoader = new GLTFLoader(manager);
            const draco = new DRACOLoader();
            draco.setDecoderPath('/draco/');
            gltfLoader.setDRACOLoader(draco);
            try {
              const gltf = await gltfLoader.loadAsync(url);
              mountLoadedObject(gltf.scene, gltf.animations || []);
            } finally {
              draco.dispose();
            }
          } else if (ext === '.fbx') {
            const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
            const fbxLoader = new FBXLoader(manager);
            const fbx = await fbxLoader.loadAsync(url);
            mountLoadedObject(fbx, fbx.animations || []);
          } else if (ext === '.obj') {
            const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
            const objLoader = new OBJLoader(manager);
            if (!localOnly && file.companionMtlUrl) {
              try {
                const { MTLLoader } = await import('three/examples/jsm/loaders/MTLLoader.js');
                const mtlLoader = new MTLLoader();
                const materials = await mtlLoader.loadAsync(file.companionMtlUrl);
                materials.preload();
                objLoader.setMaterials(materials);
              } catch {
                // Fallback to default studio clay material if MTL references external missing textures
              }
            }
            const obj = await objLoader.loadAsync(url);
            mountLoadedObject(obj, []);
          } else if (ext === '.stl') {
            const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
            const stlLoader = new STLLoader(manager);
            const geom = await stlLoader.loadAsync(url);
            const mesh = new THREE.Mesh(geom, defaultMat);
            mountLoadedObject(mesh, []);
          } else if (ext === '.ply') {
            const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
            const plyLoader = new PLYLoader(manager);
            const geom = await plyLoader.loadAsync(url);
            geom.computeVertexNormals();
            const hasColors = Boolean(geom.attributes.color);
            const mat = new THREE.MeshStandardMaterial({
              color: hasColors ? 0xffffff : 0xd4d4d8,
              vertexColors: hasColors,
              roughness: 0.48,
              metalness: 0.1,
              side: THREE.DoubleSide,
            });
            const mesh = new THREE.Mesh(geom, mat);
            mountLoadedObject(mesh, []);
          } else if (!localOnly && ext === '.dae') {
            const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
            const daeLoader = new ColladaLoader();
            const dae = await daeLoader.loadAsync(url);
            mountLoadedObject(dae.scene, dae.scene.animations || []);
          } else if (!localOnly && ext === '.usdz') {
            const { USDZLoader } = await import('three/examples/jsm/loaders/USDZLoader.js');
            const usdzLoader = new USDZLoader();
            const group = await usdzLoader.loadAsync(url);
            mountLoadedObject(group, []);
          } else {
            throw new Error(`暂不支持直接 WebGL 解码 ${ext}，请导出为 FBX / GLB / OBJ / USDZ`);
          }
        } catch (err) {
          if (!cancelled) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
            setLoading(false);
          }
        }
      };

      // Render a static model only after a change. A hidden inspector must not
      // keep the GPU busy or jump ahead in the animation after being restored.
      let frame: number | null = null;
      let previousTime = 0;
      let uiTimer = 0;
      const redraw = () => {
        if (frame === null && !cancelled && container.clientWidth && container.clientHeight) {
          frame = requestAnimationFrame(draw);
        }
      };
      const draw = (time: number) => {
        frame = null;
        if (cancelled || !container.clientWidth || !container.clientHeight) return;
        const dt = previousTime ? Math.min(0.1, (time - previousTime) / 1000) : 0;
        previousTime = time;
        if (mixerRef.current && playingRef.current) {
          mixerRef.current.update(dt * speedRef.current);
          uiTimer += dt;
          if (uiTimer > 0.08 && activeActionRef.current) {
            uiTimer = 0;
            setScrubTime(activeActionRef.current.time);
          }
        }
        if (turntableRef.current && rootObjRef.current) {
          rootObjRef.current.rotation.y += dt * 0.65;
        }
        controls.update();
        renderer.render(scene, camera);
        if ((mixerRef.current && playingRef.current) || (turntableRef.current && rootObjRef.current)) redraw();
      };
      redrawRef.current = redraw;
      controls.addEventListener('change', redraw);
      void loadAsset().then(redraw);

      const ro = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect || rect.width < 40 || rect.height < 40) return;
        camera.aspect = rect.width / rect.height;
        camera.updateProjectionMatrix();
        renderer.setSize(rect.width, rect.height, false);
        redraw();
      });
      ro.observe(container);

      disposeViewport = () => {
        ro.disconnect();
        if (frame !== null) cancelAnimationFrame(frame);
        redrawRef.current = null;
        controls.removeEventListener('change', redraw);
        controls.dispose();
        mixerRef.current?.stopAllAction();
        mixerRef.current = null;
        activeActionRef.current = null;
        rootObjRef.current = null;
        clipsRef.current = [];
        gridRef.current = null;
        axesRef.current = null;
        controlsRef.current = null;
        cameraRef.current = null;
        rendererRef.current = null;
        releaseObject(scene);
        defaultMat.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
      if (cancelled) {
        disposeViewport();
        disposeViewport = null;
      }
    };

    void initThreeViewport().catch((err) => {
      if (!cancelled) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      disposeViewport?.();
      disposeViewport = null;
    };
  }, [file.path, file.mediaUrl, file.ext, file.companionMtlUrl, localOnly]);

  const handleSelectClip = (idx: number) => {
    const mixer = mixerRef.current;
    const clip = clipsRef.current[idx];
    if (!mixer || !clip) return;
    mixer.stopAllAction();
    const next = mixer.clipAction(clip);
    next.reset().play();
    activeActionRef.current = next;
    setActiveClipIdx(idx);
    setStats((s) => ({ ...s, durationSec: clip.duration }));
    redrawRef.current?.();
  };

  const handleScrub = (nextSec: number) => {
    const mixer = mixerRef.current;
    const action = activeActionRef.current;
    if (!mixer || !action) return;
    setAnimPlaying(false);
    action.paused = false;
    action.time = nextSec;
    mixer.update(0);
    setScrubTime(nextSec);
    redrawRef.current?.();
  };

  const handleResetView = () => {
    if (!cameraRef.current || !controlsRef.current || !initialCamPosRef.current || !initialTargetRef.current) return;
    cameraRef.current.position.copy(initialCamPosRef.current);
    controlsRef.current.target.copy(initialTargetRef.current);
    controlsRef.current.update();
  };

  const handleCaptureFrame = () => {
    const canvas = rendererRef.current?.domElement;
    if (!canvas || !onCaptureToChat) return;
    const dataUrl = canvas.toDataURL('image/png');
    onCaptureToChat(dataUrl, `${file.name} (3D 视口快照)`);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-viewport-bg)]">
      {/* 3D Viewport Studio Header */}
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[11.5px] select-none">
        <div className="flex min-w-0 items-center gap-2">
          <Box size={14} className="shrink-0 text-[#38bdf8]" />
          <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
            {file.name}
          </span>
          <span className="shrink-0 rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] uppercase text-[var(--dcc-secondary)]">
            {file.ext.replace('.', '')} · {formatBytes(file.sizeBytes)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setWireframe((v) => !v)}
            aria-pressed={wireframe}
            className={`rounded-[7px] border px-2 py-1 text-[11px] transition-colors ${
              wireframe
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
            }`}
          >
            线框
          </button>
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            aria-pressed={showGrid}
            aria-label="显示世界网格与坐标轴"
            title="显示/隐藏世界网格与坐标轴"
            className={`grid h-[26px] w-[26px] place-items-center rounded-[7px] border ${
              showGrid
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            <Grid3x3 size={12} />
          </button>
          <button
            type="button"
            onClick={() => setTurntable((v) => !v)}
            aria-pressed={turntable}
            className={`rounded-[7px] border px-2 py-1 text-[11px] transition-colors ${
              turntable
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
            }`}
          >
            转台
          </button>
          <button
            type="button"
            onClick={handleResetView}
            aria-label="重置摄像机视角"
            title="重置摄像机视角"
            className="grid h-[26px] w-[26px] place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <RotateCcw size={12} />
          </button>
          {onCaptureToChat && (
            <button
              type="button"
              onClick={handleCaptureFrame}
              className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
            >
              <SnapshotCameraIcon decorative size={11.5} />
              <span>截帧微调</span>
            </button>
          )}
          {file.mediaUrl && (
            <a
              href={file.mediaUrl}
              download={file.name}
              className="grid h-[26px] w-[26px] place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              title="下载原始模型资产"
            >
              <DownloadsIcon decorative size={12} />
            </a>
          )}
        </div>
      </div>

      {/* WebGL Interactive Canvas */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={mountRef} className="absolute inset-0 cursor-grab active:cursor-grabbing" />

        {loading && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[var(--dcc-viewport-bg)] text-[12.5px] text-[var(--dcc-secondary)]">
            <div className="flex items-center gap-2 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-2">
              <RefreshCw size={13} className="motion-safe:animate-spin text-[var(--dcc-link)]" />
              <span>正在解码 3D 几何体与骨骼动画 ({file.name})…</span>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="absolute inset-0 grid place-items-center bg-[var(--dcc-viewport-bg)] p-6">
            <div className="max-w-[380px] space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 text-center text-[12.5px] text-[var(--dcc-text)]">
              <div className="font-semibold text-[var(--dcc-failed)]">3D 模型解析失败</div>
              <div className="font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">{errorMsg}</div>
            </div>
          </div>
        )}

        {/* Bottom-Left Geometry Telemetry Overlay */}
        {!loading && !errorMsg && (
          <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-popover)] px-3 py-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-text)] backdrop-blur-sm">
            <span>Meshes: {stats.meshes}</span>
            <span>·</span>
            <span>Verts: {stats.vertices.toLocaleString()}</span>
            <span>·</span>
            <span>Tris: {stats.triangles.toLocaleString()}</span>
            <span>·</span>
            <span>BBox: {stats.boundsText}</span>
            <span className="text-[var(--dcc-muted)]">· 左键旋转 / 右键平移 / 滚轮缩放</span>
          </div>
        )}
      </div>

      {/* Skinned / Keyframe Animation Transport Bar (Appears automatically for animated FBX / GLB!) */}
      {stats.clips.length > 0 && (
        <div className="flex h-[40px] shrink-0 items-center gap-2.5 border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => setAnimPlaying((p) => !p)}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]"
          >
            {animPlaying ? <PauseStreamIcon decorative size={12} /> : <PlayStreamIcon decorative size={12} />}
          </button>

          {stats.clips.length > 1 && (
            <select
              value={activeClipIdx}
              onChange={(e) => handleSelectClip(Number(e.target.value))}
              className="h-7 max-w-[140px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-text)]"
            >
              {stats.clips.map((name, i) => (
                <option key={`${name}-${i}`} value={i}>
                  {name}
                </option>
              ))}
            </select>
          )}

          <input
            type="range"
            min={0}
            max={Math.max(0.01, stats.durationSec)}
            step={0.01}
            value={Math.min(scrubTime, stats.durationSec || 0.01)}
            onInput={(e) => handleScrub(Number(e.currentTarget.value))}
            onChange={(e) => handleScrub(Number(e.target.value))}
            className="h-1.5 min-w-0 flex-1 accent-[#38bdf8]"
          />

          <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            {scrubTime.toFixed(2)}s / {stats.durationSec.toFixed(2)}s (F
            {Math.max(1, Math.round(scrubTime * 24) + 1)})
          </span>

          <button
            type="button"
            onClick={() => setAnimSpeed((s) => (s === 1 ? 0.5 : s === 0.5 ? 2 : 1))}
            className="h-6 rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]"
          >
            {animSpeed}x
          </button>
        </div>
      )}
    </div>
  );
}

function HdrExrPreviewSurface({
  file,
  onCaptureToChat,
}: {
  file: LoadedWorkspaceFile;
  onCaptureToChat?: (dataUrl: string, label: string) => void;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const camRef = useRef<THREE.OrthographicCamera | null>(null);

  const [exposureEv, setExposureEv] = useState(0);
  const exposureEvRef = useRef(0);
  exposureEvRef.current = exposureEv;
  const [resolutionText, setResolutionText] = useState('');
  const [loading, setLoading] = useState(true);
  const [errText, setErrText] = useState<string | null>(null);

  useEffect(() => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const cam = camRef.current;
    if (!renderer || !scene || !cam) return;
    renderer.toneMappingExposure = Math.pow(2, exposureEv);
    renderer.render(scene, cam);
  }, [exposureEv]);

  useEffect(() => {
    const container = mountRef.current;
    const url = file.mediaUrl;
    if (!container || !url) return;

    let cancelled = false;
    let disposed = false;
    let tex: { dispose: () => void } | null = null;
    let renderer: THREE.WebGLRenderer | null = null;
    let geom: THREE.PlaneGeometry | null = null;
    let mat: THREE.MeshBasicMaterial | null = null;

    const disposeHdr = () => {
      if (disposed) return;
      disposed = true;
      geom?.dispose();
      geom = null;
      mat?.dispose();
      mat = null;
      tex?.dispose();
      tex = null;
      if (renderer) {
        renderer.dispose();
        renderer.domElement.remove();
        renderer = null;
      }
      rendererRef.current = null;
      sceneRef.current = null;
      camRef.current = null;
    };

    rendererRef.current = null;
    sceneRef.current = null;
    camRef.current = null;
    setLoading(true);
    setErrText(null);

    const loadHdr = async () => {
      try {
        const isHdr = file.ext.toLowerCase() === '.hdr';
        const [THREE, loadedTex] = await Promise.all([
          import('three'),
          isHdr
            ? import('three/examples/jsm/loaders/RGBELoader.js').then(({ RGBELoader }) =>
                new RGBELoader().loadAsync(url),
              )
            : import('three/examples/jsm/loaders/EXRLoader.js').then(({ EXRLoader }) =>
                new EXRLoader().loadAsync(url),
              ),
        ]);
        if (cancelled) {
          loadedTex.dispose();
          return;
        }
        tex = loadedTex;

        const nextRenderer = new THREE.WebGLRenderer({
          antialias: true,
          preserveDrawingBuffer: true,
        });
        renderer = nextRenderer;
        nextRenderer.toneMapping = THREE.ACESFilmicToneMapping;
        nextRenderer.toneMappingExposure = Math.pow(2, exposureEvRef.current);

        const scene = new THREE.Scene();
        const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

        const imgW = loadedTex.image?.width || 1024;
        const imgH = loadedTex.image?.height || 576;
        setResolutionText(`${imgW} × ${imgH} · Linear Float HDR`);

        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(imgW, imgH));
        const outW = Math.max(240, Math.round(imgW * scale));
        const outH = Math.max(160, Math.round(imgH * scale));
        nextRenderer.setSize(outW, outH);
        nextRenderer.domElement.style.maxWidth = '100%';
        nextRenderer.domElement.style.maxHeight = '100%';
        nextRenderer.domElement.style.height = 'auto';
        nextRenderer.domElement.style.width = 'auto';
        nextRenderer.domElement.style.borderRadius = '10px';

        geom = new THREE.PlaneGeometry(2, 2);
        mat = new THREE.MeshBasicMaterial({ map: loadedTex });
        const quad = new THREE.Mesh(geom, mat);
        scene.add(quad);
        container.innerHTML = '';
        container.appendChild(nextRenderer.domElement);
        nextRenderer.render(scene, cam);

        if (cancelled) {
          disposeHdr();
          return;
        }

        rendererRef.current = nextRenderer;
        sceneRef.current = scene;
        camRef.current = cam;
        setLoading(false);
      } catch (err) {
        disposeHdr();
        if (!cancelled) {
          setErrText(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    };

    void loadHdr();

    return () => {
      cancelled = true;
      disposeHdr();
    };
  }, [file.path, file.mediaUrl, file.ext]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-viewport-bg)]">
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[11.5px]">
        <div className="flex min-w-0 items-center gap-2">
          <ThemeSunIcon decorative size={14} className="shrink-0 text-[#f59e0b]" />
          <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
            {file.name}
          </span>
          {resolutionText && (
            <span className="hidden font-mono-tabular text-[10.5px] text-[var(--dcc-muted)] sm:inline">
              {resolutionText}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
            EV {exposureEv >= 0 ? `+${exposureEv.toFixed(1)}` : exposureEv.toFixed(1)}
          </span>
          <input
            type="range"
            min={-3.5}
            max={3.5}
            step={0.1}
            value={exposureEv}
            onChange={(e) => setExposureEv(Number(e.target.value))}
            className="w-20 accent-[#f59e0b]"
          />
          {onCaptureToChat && (
            <button
              type="button"
              onClick={() => {
                const canvas = rendererRef.current?.domElement;
                if (canvas) {
                  onCaptureToChat(canvas.toDataURL('image/png'), `${file.name} (EV ${exposureEv})`);
                }
              }}
              className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)]"
            >
              <SnapshotCameraIcon decorative size={11.5} />
              <span>引用到对话</span>
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">
        <div ref={mountRef} className="flex max-h-full max-w-full items-center justify-center" />
        {loading && (
          <div className="text-[12.5px] text-[var(--dcc-secondary)]">正在解码线性 OpenEXR / HDR 通道…</div>
        )}
        {errText && <div className="text-[12.5px] text-[var(--dcc-failed)]">{errText}</div>}
      </div>
    </div>
  );
}

export function UniversalAssetViewport({
  file,
  studioOrigin,
  agentName = 'DCC Buddy',
  isolatedHtml = false,
  onOpenFile,
  onAskAgentToGenerate,
  onCaptureToChat,
}: {
  file: LoadedWorkspaceFile;
  studioOrigin: string;
  agentName?: string;
  /** Resource Space imports are untrusted, including same-origin HTML and srcdoc. */
  isolatedHtml?: boolean;
  onOpenFile: (path: string, title?: string) => void;
  onAskAgentToGenerate: (prompt: string) => void;
  onCaptureToChat?: (dataUrl: string, label: string) => void;
}) {
  const [htmlSourceFile, setHtmlSourceFile] = useState<LoadedWorkspaceFile>();
  const htmlBinding = file.mediaKind === 'html' ? resolveHtmlPreviewBinding(file) : undefined;
  if (htmlBinding?.mode === 'blocked' && (file.exists !== false || htmlBinding.reason !== 'empty')) {
    return (
      <LocalHtmlPreview
        key={JSON.stringify([studioOrigin, isolatedHtml, file.path, file.name, file.updatedAt, file.sizeBytes])}
        file={file}
        studioOrigin={studioOrigin}
        reason={htmlBinding.reason}
      />
    );
  }

  // 1. Not-Yet-Exported / Planned File Inspector (Zero HTTP 400!)
  if (file.exists === false) {
    const extLabel = (file.ext || '.asset').replace('.', '').toUpperCase();
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--dcc-canvas)] p-5">
        <div className="mx-auto w-full max-w-[620px] space-y-4">
          <div className="rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4">
            <div className="flex items-start gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-[var(--dcc-active)] text-[#f59e0b]">
                <Box size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-tabular text-[14px] font-semibold text-[var(--dcc-text)]">
                    {file.name}
                  </span>
                  <span className="rounded-full border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-[#f59e0b]">
                    待导出 / 尚未落盘 ({extLabel})
                  </span>
                </div>
                <p className="mt-1 text-[12.5px] leading-[1.6] text-[var(--dcc-secondary)]">
                  该文件是对话中提到的计划产物路径（<code className="font-mono-tabular">{file.path}</code>
                  ），当前磁盘上尚未生成实体文件。你可以一键让 {agentName} 立即生成或导出该文件，或直接预览下方已落盘的同目录 3D 模型与渲染资产。
                </p>

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onAskAgentToGenerate(
                        `请帮我生成并导出文件 \`${file.path}\`（如对应 DCC 在线请按当前规范导出，完成后附上可预览链接）。`,
                      )
                    }
                    className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-send-bg)] px-3 text-[12px] font-medium text-[var(--dcc-send-fg)] transition-opacity hover:opacity-90"
                  >
                    <Zap size={12.5} />
                    <span>让 {agentName} 立即生成 / 导出 {file.name}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {(file.relatedFiles?.length ?? 0) > 0 && (
            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-[var(--dcc-secondary)]">
                工作区中已落盘、可直接交互预览的 3D 模型与资产 ({file.relatedFiles!.length})
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {file.relatedFiles!.map((rel) => (
                  <button
                    key={rel.path}
                    type="button"
                    onClick={() => onOpenFile(rel.path, rel.name)}
                    className="flex items-center justify-between gap-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2.5 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {rel.mediaKind === 'model3d' ? (
                        <Box size={14} className="shrink-0 text-[#38bdf8]" />
                      ) : rel.mediaKind === 'video' ? (
                        <Film size={14} className="shrink-0 text-[#a78bfa]" />
                      ) : rel.mediaKind === 'image' || rel.mediaKind === 'hdr_image' ? (
                        <ImageIcon size={14} className="shrink-0 text-[#22c55e]" />
                      ) : (
                        <DocumentIcon decorative size={14} className="shrink-0 text-[var(--dcc-secondary)]" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
                          {rel.name}
                        </div>
                        <div className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {rel.mediaKind?.toUpperCase()} · {formatBytes(rel.sizeBytes)}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] text-[var(--dcc-link)]">预览 →</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 2. Interactive Three.js WebGL 3D Model Viewport (`.fbx`, `.glb`, `.gltf`, `.obj`, `.stl`, `.ply`, `.dae`, `.usdz`)
  if (file.mediaKind === 'model3d') {
    return <ThreeDModelSurface file={file} onCaptureToChat={onCaptureToChat} />;
  }

  // 3. Linear Float OpenEXR / Radiance HDR Preview (`.exr`, `.hdr`)
  if (file.mediaKind === 'hdr_image') {
    return <HdrExrPreviewSurface file={file} onCaptureToChat={onCaptureToChat} />;
  }

  // 4. Interactive Directory & Studio Asset Gallery (`P:/tmp/dcc_buddy_e2e/` etc.)
  if (file.mediaKind === 'directory') {
    const entries: DirectoryPreviewEntry[] = file.directoryEntries ?? [];
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
        <div className="flex h-[42px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px]">
          <div className="flex min-w-0 items-center gap-2">
            <FolderOpen size={14} className="shrink-0 text-[#f59e0b]" />
            <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
              {file.path}
            </span>
          </div>
          <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
            {entries.length} 项资产
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <div className="grid gap-2.5 sm:grid-cols-2">
            {entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() => onOpenFile(entry.path, entry.name)}
                className="group flex flex-col overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
              >
                {entry.mediaKind === 'image' && entry.mediaUrl && (
                  <div className="h-[112px] w-full overflow-hidden border-b border-[var(--dcc-divider)] bg-[var(--dcc-viewport-bg)]">
                    <img
                      src={entry.mediaUrl}
                      alt={entry.name}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
                    />
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 p-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    {entry.isDir ? (
                      <FolderOpen size={14} className="shrink-0 text-[#f59e0b]" />
                    ) : entry.mediaKind === 'model3d' ? (
                      <Box size={14} className="shrink-0 text-[#38bdf8]" />
                    ) : entry.mediaKind === 'video' ? (
                      <Film size={14} className="shrink-0 text-[#a78bfa]" />
                    ) : entry.mediaKind === 'hdr_image' ? (
                      <ThemeSunIcon decorative size={14} className="shrink-0 text-[#f59e0b]" />
                    ) : (
                      <FileCode2 size={14} className="shrink-0 text-[var(--dcc-secondary)]" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
                        {entry.name}
                      </div>
                      <div className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        {entry.isDir
                          ? '文件夹'
                          : `${(entry.mediaKind || entry.ext || 'file').toUpperCase()} · ${formatBytes(entry.sizeBytes)}`}
                      </div>
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // 5. HTML Live Sandbox + Source Dual Viewer (`krita_showcase.html`, interactive HTML reports)
  if (htmlBinding && htmlBinding.mode !== 'blocked') {
    const htmlSourceMode = htmlSourceFile === file;
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
        <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px]">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
              {file.name}
            </span>
            <span
              data-testid="html-sandbox-badge"
              title={isolatedHtml ? '只读沙箱 · 脚本已停用' : 'HTML 预览运行在独立不透明源沙箱中（仅允许脚本交互，禁止访问桌面端存储与 IPC）'}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--dcc-secondary)]"
            >
              <ShieldCheck size={11} className="shrink-0 text-[var(--dcc-success)]" />
              <span>沙箱隔离</span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setHtmlSourceFile(htmlSourceMode ? undefined : file)}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)]"
            >
              {htmlSourceMode ? <Eye size={12} /> : <Code2 size={12} />}
              <span>{htmlSourceMode ? '实时渲染预览' : '查看源码'}</span>
            </button>
          </div>
        </div>
        {htmlSourceMode ? (
          <pre className="flex-1 overflow-auto bg-[var(--dcc-code-block)] p-3.5 font-mono-tabular text-[12px] leading-[1.6] text-[var(--dcc-text)]">
            {file.content}
          </pre>
        ) : (
          <iframe
            key={isolatedHtml ? 'static' : 'interactive'}
            src={htmlBinding.mode === 'src' ? htmlBinding.src : undefined}
            srcDoc={htmlBinding.mode === 'srcDoc' ? htmlBinding.srcDoc : undefined}
            title={file.name}
            sandbox={isolatedHtml ? '' : htmlBinding.sandbox}
            referrerPolicy={htmlBinding.referrerPolicy}
            className="h-full w-full flex-1 border-0 bg-[var(--dcc-canvas)]"
          />
        )}
      </div>
    );
  }

  // 6. Native PDF Reader
  if (file.mediaKind === 'pdf' && file.mediaUrl) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
        <div className="flex h-[40px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px]">
          <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
            {file.name}
          </span>
          <a
            href={file.mediaUrl}
            download={file.name}
            className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <DownloadsIcon decorative size={11.5} />
            <span>下载 PDF</span>
          </a>
        </div>
        <iframe src={file.mediaUrl} title={file.name} className="h-full w-full flex-1 border-0" />
      </div>
    );
  }

  // 7. Studio Audio Preview (`.mp3`, `.wav`, `.flac`, `.ogg`)
  if (file.mediaKind === 'audio' && file.mediaUrl) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--dcc-canvas)] p-6">
        <div className="w-full max-w-[440px] space-y-4 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-5">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-[10px] bg-[var(--dcc-active)] text-[var(--dcc-text)]">
              <Volume2 size={18} />
            </div>
            <div className="min-w-0">
              <div className="truncate font-mono-tabular text-[13.5px] font-semibold text-[var(--dcc-text)]">
                {file.name}
              </div>
              <div className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {file.ext.toUpperCase()} · {formatBytes(file.sizeBytes)}
              </div>
            </div>
          </div>
          <audio src={file.mediaUrl} controls className="w-full" />
        </div>
      </div>
    );
  }

  // 8. DCC Proprietary Scene & USD/Alembic/VDB Asset Inspector (`.ma`, `.mb`, `.blend`, `.hip`, `.usd*`, `.abc`, `.vdb`)
  const dccInfo = inferDccOwnerFromExt(file.ext);
  const ext = file.ext.toLowerCase();
  const hasPreview = sourceExtensions.includes(ext);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
      <div className="flex h-[42px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px]">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles size={13.5} className="shrink-0 text-[#38bdf8]" />
          <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
            {file.name}
          </span>
          <span className="rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
            {dccInfo.label} · {formatBytes(file.sizeBytes)}
          </span>
        </div>
        {ext !== '.psd' && <button
          type="button"
          onClick={() =>
            onAskAgentToGenerate(
              `请在 ${dccInfo.label} 中打开工程文件 \`${file.path}\`，并导出一份供侧边栏 3D 视口直接交互预览的 \`.glb\` 或 \`.fbx\` 副本。`,
            )
          }
          className="inline-flex h-[26px] items-center gap-1 rounded-[7px] bg-[var(--dcc-send-bg)] px-2.5 text-[11px] font-medium text-[var(--dcc-send-fg)]"
        >
          <Box size={11.5} />
          <span>转译 3D 视口预览</span>
        </button>}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto bg-[var(--dcc-code-block)] p-4 font-mono-tabular text-[12px] leading-[1.6] text-[var(--dcc-text)]">
        {hasPreview && <SourceFilePreview key={file.path + file.updatedAt} file={file} ext={ext} bridge={studioOrigin} />}
        <pre className="shrink-0 whitespace-pre-wrap">{file.content}</pre>
      </div>
    </div>
  );
}
