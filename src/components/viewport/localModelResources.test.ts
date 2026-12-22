import { describe, expect, it } from 'vitest';
import { DefaultLoadingManager, Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { localModelResources } from './localModelResources';

describe('Studio model file selection', () => {
  it('keeps the file and embedded data accessible without changing other loaders', () => {
    const local = localModelResources('blob:fixture');
    for (const url of ['blob:fixture', 'blob:texture', 'data:image/png;base64,AAAA']) {
      expect(local.resolveURL(url)).toBe(url);
    }
    for (const url of ['./mesh.bin', '../other.png', 'file:///scene.bin', 'https://example.invalid/texture']) {
      expect(() => local.resolveURL(url)).toThrow(/GLB/);
      expect(DefaultLoadingManager.resolveURL(url)).toBe(url);
    }
  });

  it('rejects an external glTF buffer before networking', async () => {
    const loader = new GLTFLoader(localModelResources('blob:fixture'));
    const scene = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ uri: 'https://example.invalid/model.bin', byteLength: 36 }],
    };
    await expect(loader.parseAsync(JSON.stringify(scene), '')).rejects.toThrow(/GLB/);
  });

  it('decodes a triangle using the actual OBJ loader', () => {
    const loader = new OBJLoader(localModelResources('blob:fixture'));
    const scene = loader.parse('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    const mesh = scene.children[0] as Mesh;
    expect(mesh.isMesh).toBe(true);
    expect(mesh.geometry.attributes.position.count).toBe(3);
  });
});
