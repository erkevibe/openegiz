import {
  AmbientLight, Box3, Color, DirectionalLight, Material, MathUtils, Mesh, Object3D,
  PerspectiveCamera, Quaternion, Raycaster, Scene, Texture, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { evaluateRules, type Binding } from './bindings';

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
}

export interface Options {
  sceneUrl: string;
  background: 'theme' | 'transparent' | 'color';
  backgroundColor?: string;
  camera?: CameraPose;
  selectionVariable: string;
  bindings: Binding[];
}

export function resolveSceneUrl(value: string, base: string) {
  const input = value.trim();
  if (!input || /^[\\/]{2}|\\/.test(input)) {
    return undefined;
  }
  try {
    const url = new URL(input, base);
    const absolute = /^https?:\/\//i.test(input);
    if ((!absolute && (/^[a-z][a-z\d+.-]*:/i.test(input) || url.origin !== new URL(base).origin)) ||
        !/^https?:$/.test(url.protocol) || !/\.(glb|gltf)$/i.test(url.pathname)) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

export function disposeModel(...roots: Object3D[]) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const geometries = new Set<Mesh['geometry']>();
  const skeletons = new Set<import('three').Skeleton>();
  roots.forEach((root) => root.traverse((object) => {
    if (object instanceof Mesh || 'geometry' in object) {
      const mesh = object as Mesh;
      if (mesh.geometry) {
        geometries.add(mesh.geometry);
      }
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (material) {
          materials.add(material);
        }
      }
    }
    const skeleton = 'skeleton' in object ? (object as import('three').SkinnedMesh).skeleton : undefined;
    if (skeleton) {
      skeletons.add(skeleton);
    }
  }));
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) {
        textures.add(value);
      }
    }
    material.dispose();
  }
  const images = new Set<ImageBitmap>();
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) {
      images.add(texture.image);
    }
    texture.dispose();
  }
  images.forEach((image) => image.close());
  geometries.forEach((geometry) => geometry.dispose());
  skeletons.forEach((skeleton) => skeleton.dispose());
}

interface BoundNode {
  binding: Binding;
  value?: number;
  key: string;
  color?: string;
}

export class SceneView {
  private readonly renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(45);
  private readonly controls: OrbitControls;
  private readonly nodes = new Map<string, Object3D>();
  private readonly duplicates = new Set<string>();
  private readonly bound = new Map<Object3D, BoundNode>();
  private readonly poses = new Map<Object3D, { position: Vector3; quaternion: Quaternion; visible: boolean }>();
  private readonly materials = new Map<Mesh, { original: Mesh['material']; clones: Material[] }>();
  private readonly raycaster = new Raycaster();
  private readonly attributes = new Set<string>();
  private selected?: Object3D;
  private root?: Object3D;
  private readonly bounds = new Box3();
  private allScenes: Object3D[] = [];

  constructor(private readonly host: HTMLDivElement) {
    const canvas = this.renderer.domElement;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    canvas.style.display = 'block';
    host.appendChild(canvas);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.addEventListener('change', this.render);
    const keyLight = new DirectionalLight(0xffffff, 2.5);
    keyLight.position.set(4, 8, 5);
    this.scene.add(new AmbientLight(0xffffff, 1.5), keyLight);
    this.resize();
  }

  load(root: Object3D, scenes: Object3D[], nameOf: (node: Object3D) => string | undefined) {
    this.root = root;
    this.allScenes = scenes;
    this.scene.add(root);
    this.bounds.setFromObject(root);
    root.traverse((node) => {
      const name = nameOf(node);
      if (!name) {
        return;
      }
      if (this.nodes.has(name)) {
        this.duplicates.add(name);
      } else {
        this.nodes.set(name, node);
      }
    });
  }

  fit(pose?: CameraPose) {
    if (!this.root) {
      return;
    }
    const center = this.bounds.getCenter(new Vector3());
    const radius = Math.max(this.bounds.getSize(new Vector3()).length() / 2, 0.01);
    const vertical = MathUtils.degToRad(this.camera.fov / 2);
    const halfFov = Math.min(vertical, Math.atan(Math.tan(vertical) * this.camera.aspect));
    const distance = radius / Math.sin(halfFov) * 1.12;
    this.camera.near = radius / 1000;
    this.camera.far = Math.max(radius * 100, distance * 10);
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(new Vector3(1, 0.8, 1.25).normalize(), distance);
    if (pose) {
      this.camera.position.fromArray(pose.position);
      this.controls.target.fromArray(pose.target);
      this.camera.far = Math.max(this.camera.far, this.camera.position.distanceTo(center) + radius * 2);
    }
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  resize() {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.render();
  }

  setBackground(color: string | null) {
    this.scene.background = color === null ? null : new Color(color);
    this.render();
  }

  apply(bindings: Binding[], values: Array<number | undefined>) {
    this.restore();
    for (const name of this.attributes) {
      this.host.removeAttribute(name);
    }
    this.attributes.clear();
    this.bound.clear();
    const duplicateNames = new Set<string>();
    bindings.forEach((binding, index) => {
      const node = this.nodes.get(binding.node);
      if (!node || this.bound.has(node)) {
        return;
      }
      if (this.duplicates.has(binding.node)) {
        duplicateNames.add(binding.node);
      }
      const key = 'data-node-' + binding.node.toLowerCase().replace(/[^a-z0-9]/g, '-');
      const rules = evaluateRules(binding, values[index]);
      this.bound.set(node, { binding, value: values[index], key, color: rules.color });
      this.poses.set(node, { position: node.position.clone(), quaternion: node.quaternion.clone(), visible: node.visible });
      if (rules.visible !== undefined) {
        node.visible = rules.visible;
      }
      if (rules.rotate) {
        const axis = new Vector3();
        axis[rules.rotate.axis] = 1;
        node.rotateOnAxis(axis, MathUtils.degToRad(rules.rotate.degrees));
        this.attribute(key + '-rotation', String(rules.rotate.degrees));
      }
      if (rules.translate) {
        node.position[rules.translate.axis] += rules.translate.distance;
      }
      if (rules.color) {
        this.attribute(key + '-color', '#' + new Color(rules.color).getHexString());
      }
    });
    if (this.selected && !this.bound.has(this.selected)) {
      this.selected = undefined;
    }
    this.host.dataset.boundNodes = String(this.bound.size);
    this.paint();
    this.render();
    return [...duplicateNames];
  }

  private restore() {
    for (const [node, pose] of this.poses) {
      node.position.copy(pose.position);
      node.quaternion.copy(pose.quaternion);
      node.visible = pose.visible;
    }
    this.poses.clear();
  }

  private paint() {
    const painted = new Set<Mesh>();
    this.root?.traverse((object) => {
      if (!(object instanceof Mesh)) {
        return;
      }
      const node = this.boundAncestor(object);
      const bound = node && this.bound.get(node);
      const color = bound?.color;
      const highlight = !!node && node === this.selected;
      if (!color && !highlight) {
        return;
      }
      painted.add(object);
      let materials = this.materials.get(object);
      if (!materials) {
        const original = object.material;
        const clones = (Array.isArray(original) ? original : [original]).map((material) => material.clone());
        materials = { original, clones };
        this.materials.set(object, materials);
        object.material = Array.isArray(original) ? clones : clones[0];
      }
      materials.clones.forEach((clone, index) => {
        const original = Array.isArray(materials.original) ? materials.original[index] : materials.original;
        clone.copy(original);
        if ('color' in clone && clone.color instanceof Color && color) {
          clone.color.set(color);
        }
        if (highlight) {
          if ('emissive' in clone && clone.emissive instanceof Color) {
            clone.emissive.set('#47b9ff').multiplyScalar(0.35);
          } else if ('color' in clone && clone.color instanceof Color) {
            clone.color.lerp(new Color('#47b9ff'), 0.5);
          }
        }
      });
    });
    for (const [mesh, materials] of this.materials) {
      if (!painted.has(mesh)) {
        mesh.material = materials.original;
        materials.clones.forEach((material) => material.dispose());
        this.materials.delete(mesh);
      }
    }
  }

  private boundAncestor(object: Object3D | null) {
    while (object && !this.bound.has(object)) {
      object = object.parent;
    }
    return object;
  }

  hit(x: number, y: number) {
    if (!this.root) {
      return undefined;
    }
    const { width, height } = this.host.getBoundingClientRect();
    this.raycaster.setFromCamera(new Vector2(2 * x / width - 1, 1 - 2 * y / height), this.camera);
    const hit = this.raycaster.intersectObject(this.root).find(({ object }) => {
      for (let node: Object3D | null = object; node; node = node.parent) {
        if (!node.visible) {
          return false;
        }
      }
      return true;
    });
    const node = hit && this.boundAncestor(hit.object);
    return node ? { node, ...this.bound.get(node)! } : undefined;
  }

  select(node?: Object3D) {
    this.selected = node;
    this.paint();
    this.render();
  }

  private attribute(name: string, value: string) {
    this.host.setAttribute(name, value);
    this.attributes.add(name);
  }

  render = () => {
    this.renderer.render(this.scene, this.camera);
    for (const [node, bound] of this.bound) {
      const center = new Box3().setFromObject(node).getCenter(new Vector3()).project(this.camera);
      const x = (center.x + 1) * this.host.clientWidth / 2;
      const y = (1 - center.y) * this.host.clientHeight / 2;
      this.attribute(bound.key + '-screen', `${x.toFixed(2)},${y.toFixed(2)}`);
    }
  };

  dispose() {
    this.controls.dispose();
    this.restore();
    this.bound.clear();
    this.paint();
    this.attributes.forEach((name) => this.host.removeAttribute(name));
    disposeModel(...this.allScenes);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
