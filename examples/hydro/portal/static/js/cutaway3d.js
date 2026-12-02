/**
 * Interactive Three.js Parametric 3D Gorge & Diversion Cutaway (#89).
 *
 * Parametrically generated from the active site's real Gross Head, Net Head,
 * terrain slope, conveyance length, and matched turbine runner class
 * (Pelton, Francis, Kaplan, or Turgo).
 *
 * Gracefully falls back to an interactive 3D-projected Canvas2D cutaway if
 * Three.js is unavailable offline or WebGL is disabled in headless Chromium,
 * guaranteeing zero uncaught WebGL or console errors.
 */

import { t } from './i18n.js';

const PALETTE = {
  bg: 0xf4f6f7,
  rockTop: 0xd8d1c2,
  rockMid: 0xc2b8a5,
  rockDeep: 0x9f9583,
  rockCut: 0x807768,
  waterNormal: 0x184e77,
  waterWet: 0x226a9c,
  waterStress: 0xc84b31,
  spillway: 0x4ea3d1,
  penstock: 0x2c3842,
  concrete: 0xdce2e7,
  powerhouseRoof: 0x4a5863,
  copper: 0xc84b31,
  teal: 0x1f7a6e,
  ochre: 0x9a6b2f,
  runnerMetal: 0xd9822b,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

export class HydroCutaway3D {
  constructor(container) {
    this.container = container;
    this.siteParams = null;
    this.scenarioState = {
      scenario: 'normal',
      multiplier: 1.0,
      ecoStress: false,
      ecoCompliant: true,
      spillRatio: 0.0,
      turbineSpeedRatio: 0.85,
      bypassLevelRatio: 1.0,
    };

    // Orbit camera spherical state
    this.yaw = -0.68;
    this.pitch = 0.44;
    this.distance = 13.5;
    this.dragging = false;
    this.lastPointer = { x: 0, y: 0 };

    this.mode = 'none'; // 'webgl' | 'canvas2d'
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.canvas = null;
    this.ctx2d = null;
    this.rafId = null;
    this.runnerAngle = 0;
    this.animTime = 0;
    this.dynamicRefs = {};

    this._boundPointerDown = (e) => this._onPointerDown(e);
    this._boundPointerMove = (e) => this._onPointerMove(e);
    this._boundPointerUp = () => this._onPointerUp();
    this._boundWheel = (e) => this._onWheel(e);
    this._boundDblClick = () => this.resetCamera();
    this._resizeObserver = null;
  }

  mount(siteParams, scenarioState) {
    this.siteParams = { ...siteParams };
    if (scenarioState) {
      this.scenarioState = { ...this.scenarioState, ...scenarioState };
    }
    this._teardownRenderer();
    this.container.innerHTML = '';

    const width = Math.max(260, this.container.clientWidth || 330);
    const height = Math.max(200, this.container.clientHeight || 225);

    if (window.THREE && this._tryInitWebGL(width, height)) {
      this.mode = 'webgl';
      this._buildThreeScene();
    } else {
      this.mode = 'canvas2d';
      this._initCanvas2DFallback(width, height);
    }

    this._bindInteractions(this.canvas);
    this._observeResize();
    this.updateScenario(this.scenarioState);
    this._startLoop();
  }

  _tryInitWebGL(width, height) {
    try {
      const THREE = window.THREE;
      const canvas = document.createElement('canvas');
      canvas.className = 'cutaway-canvas';
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) return false;

      const renderer = new THREE.WebGLRenderer({
        canvas,
        context: gl,
        antialias: true,
        alpha: false,
        powerPreference: 'default',
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height, false);
      renderer.setClearColor(PALETTE.bg, 1);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 120);

      this.container.appendChild(canvas);
      this.canvas = canvas;
      this.renderer = renderer;
      this.scene = scene;
      this.camera = camera;
      return true;
    } catch {
      return false;
    }
  }

  _initCanvas2DFallback(width, height) {
    const canvas = document.createElement('canvas');
    canvas.className = 'cutaway-canvas';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    this.container.appendChild(canvas);
    this.canvas = canvas;
    this.ctx2d = canvas.getContext('2d');
  }

  _deriveGeometryMetrics() {
    const p = this.siteParams || {};
    const grossHead = Math.max(5, Number(p.gross_head_m || 60));
    const lengthM = Math.max(300, Number(p.conveyance_length_m || 1500));
    const slopeDeg = clamp(Number(p.slope_deg || 15), 4, 42);
    const turbineClass = String(p.turbine_class || 'Francis');

    // Normalize into clean architectural cutaway proportions
    const dropH = clamp(1.2 + Math.log10(grossHead / 4) * 1.45, 1.4, 4.4);
    const runX = clamp(5.2 + Math.log10(lengthM / 300) * 1.8, 5.4, 8.2);
    const gorgeDepth = clamp(dropH * 0.45 + (slopeDeg / 45) * 0.8, 0.9, 2.5);

    return {
      grossHead,
      netHead: Math.max(2, Number(p.net_head_m || grossHead * 0.94)),
      lengthM,
      slopeDeg,
      turbineClass,
      dropH,
      runX,
      gorgeDepth,
    };
  }

  _buildThreeScene() {
    const THREE = window.THREE;
    const scene = this.scene;
    const m = this._deriveGeometryMetrics();
    this.dynamicRefs = {};

    // Architectural studio lighting
    const hemi = new THREE.HemisphereLight(0xfafbfd, 0x8d8578, 0.95);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 0.85);
    dir.position.set(8, 14, 10);
    scene.add(dir);
    const rim = new THREE.DirectionalLight(0x88b4d4, 0.35);
    rim.position.set(-10, 6, -8);
    scene.add(rim);

    const root = new THREE.Group();
    scene.add(root);

    const halfX = m.runX * 0.5;
    const intakeX = -halfX + 0.9;
    const intakeY = m.dropH * 0.52;
    const phX = halfX - 0.9;
    const phY = -m.dropH * 0.48;

    // 1. Layered mineral rock strata (architectural cutaway block)
    const blockDepth = 4.6;
    const strataCount = 3;
    const strataColors = [PALETTE.rockDeep, PALETTE.rockMid, PALETTE.rockTop];
    const baseBottom = phY - 1.4;

    for (let s = 0; s < strataCount; s++) {
      const frac0 = s / strataCount;
      const frac1 = (s + 1) / strataCount;
      const shape = new THREE.Shape();
      const yLeft0 = baseBottom + (intakeY + 0.45 - baseBottom) * frac0;
      const yLeft1 = baseBottom + (intakeY + 0.45 - baseBottom) * frac1;
      const yRight0 = baseBottom + (phY + 0.25 - baseBottom) * frac0;
      const yRight1 = baseBottom + (phY + 0.25 - baseBottom) * frac1;

      shape.moveTo(-halfX - 0.4, yLeft0);
      shape.lineTo(halfX + 0.4, yRight0);
      shape.lineTo(halfX + 0.4, yRight1);
      shape.lineTo(phX + 0.3, yRight1 + 0.05);
      shape.lineTo(intakeX + 0.2, yLeft1 - 0.15 * frac1);
      shape.lineTo(-halfX - 0.4, yLeft1);
      shape.closePath();

      const extrude = new THREE.ExtrudeGeometry(shape, {
        depth: blockDepth,
        bevelEnabled: false,
      });
      extrude.translate(0, 0, -blockDepth * 0.5);
      const mat = new THREE.MeshLambertMaterial({ color: strataColors[s] });
      const mesh = new THREE.Mesh(extrude, mat);
      root.add(mesh);
    }

    // Back canyon ridge wall to frame the mountain gorge
    const ridgeShape = new THREE.Shape();
    ridgeShape.moveTo(-halfX - 0.4, intakeY + 0.3);
    ridgeShape.lineTo(-halfX + 0.8, intakeY + 1.55);
    ridgeShape.lineTo(0, (intakeY + phY) * 0.5 + 1.25);
    ridgeShape.lineTo(halfX + 0.4, phY + 0.9);
    ridgeShape.lineTo(halfX + 0.4, phY + 0.15);
    ridgeShape.lineTo(-halfX - 0.4, intakeY + 0.15);
    ridgeShape.closePath();
    const ridgeGeo = new THREE.ExtrudeGeometry(ridgeShape, { depth: 0.9, bevelEnabled: false });
    ridgeGeo.translate(0, 0, -blockDepth * 0.5 - 0.1);
    const ridgeMesh = new THREE.Mesh(
      ridgeGeo,
      new THREE.MeshLambertMaterial({ color: 0xc9c1b2 })
    );
    root.add(ridgeMesh);

    // 2. Intake Weir & Headpond (upstream left)
    const weirGeo = new THREE.BoxGeometry(0.32, 0.72, 2.1);
    const weirMat = new THREE.MeshLambertMaterial({ color: PALETTE.concrete });
    const weir = new THREE.Mesh(weirGeo, weirMat);
    weir.position.set(intakeX, intakeY + 0.26, 0.2);
    root.add(weir);

    const headpondGeo = new THREE.BoxGeometry(1.2, 0.28, 1.9);
    const headpondMat = new THREE.MeshLambertMaterial({
      color: PALETTE.waterNormal,
      transparent: true,
      opacity: 0.88,
    });
    const headpond = new THREE.Mesh(headpondGeo, headpondMat);
    headpond.position.set(intakeX - 0.72, intakeY + 0.34, 0.2);
    root.add(headpond);
    this.dynamicRefs.headpond = headpond;

    // 3. Hillside Penstock (graphite steel pipe along the back side of the gorge)
    const penstockCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(intakeX + 0.1, intakeY + 0.25, -0.75),
      new THREE.Vector3(intakeX + (phX - intakeX) * 0.35, intakeY - (intakeY - phY) * 0.22, -0.82),
      new THREE.Vector3(intakeX + (phX - intakeX) * 0.72, phY + (intakeY - phY) * 0.28, -0.75),
      new THREE.Vector3(phX - 0.35, phY + 0.34, -0.62),
    ]);
    const penstockGeo = new THREE.TubeGeometry(penstockCurve, 32, 0.17, 14, false);
    const penstockMat = new THREE.MeshStandardMaterial({
      color: PALETTE.penstock,
      roughness: 0.45,
      metalness: 0.55,
    });
    const penstock = new THREE.Mesh(penstockGeo, penstockMat);
    root.add(penstock);

    // Penstock anchor blocks
    for (const u of [0.22, 0.52, 0.78]) {
      const pt = penstockCurve.getPoint(u);
      const anchor = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.38, 0.44),
        weirMat
      );
      anchor.position.set(pt.x, pt.y - 0.16, pt.z);
      root.add(anchor);
    }

    // 4. Cutaway Powerhouse (open front wall revealing the matched 3D turbine runner)
    const phGroup = new THREE.Group();
    phGroup.position.set(phX, phY + 0.55, -0.45);
    root.add(phGroup);

    const wallMat = new THREE.MeshLambertMaterial({ color: PALETTE.concrete });
    const roofMat = new THREE.MeshLambertMaterial({ color: PALETTE.powerhouseRoof });
    // Floor, back wall, side wall, roof slab
    const phFloor = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.12, 1.25), wallMat);
    phFloor.position.set(0, -0.45, 0);
    phGroup.add(phFloor);

    const phBack = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.0, 0.1), wallMat);
    phBack.position.set(0, 0.05, -0.58);
    phGroup.add(phBack);

    const phRight = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.0, 1.25), wallMat);
    phRight.position.set(0.62, 0.05, 0);
    phGroup.add(phRight);

    const phRoof = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.1, 1.32), roofMat);
    phRoof.position.set(0, 0.58, 0);
    phGroup.add(phRoof);

    // Copper-vermilion generator stator highlight
    const genMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.32, 20),
      new THREE.MeshStandardMaterial({ color: PALETTE.copper, roughness: 0.35, metalness: 0.35 })
    );
    genMesh.position.set(0.18, 0.28, -0.05);
    phGroup.add(genMesh);

    // Matched 3D Turbine Runner
    const runnerGroup = this._buildTurbineRunner(THREE, m.turbineClass);
    runnerGroup.position.set(-0.08, -0.08, 0.06);
    phGroup.add(runnerGroup);
    this.dynamicRefs.runner = runnerGroup;
    this.dynamicRefs.turbineClass = m.turbineClass;

    // Tailrace return channel from powerhouse back to lower river
    const tailrace = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 0.14, 1.3),
      new THREE.MeshLambertMaterial({ color: PALETTE.waterNormal, transparent: true, opacity: 0.85 })
    );
    tailrace.position.set(phX + 0.15, phY + 0.14, 0.45);
    root.add(tailrace);

    // 5. Parallel Natural Riverbed carrying Environmental Flow (front side of gorge)
    const bypassCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(intakeX + 0.18, intakeY + 0.16, 1.05),
      new THREE.Vector3(intakeX + (phX - intakeX) * 0.35, intakeY - (intakeY - phY) * 0.34, 1.15),
      new THREE.Vector3(intakeX + (phX - intakeX) * 0.7, phY + (intakeY - phY) * 0.22, 1.12),
      new THREE.Vector3(halfX + 0.35, phY + 0.14, 1.05),
    ]);
    const bypassGeo = new THREE.TubeGeometry(bypassCurve, 28, 0.2, 10, false);
    const bypassMat = new THREE.MeshLambertMaterial({
      color: PALETTE.waterNormal,
      transparent: true,
      opacity: 0.88,
    });
    const bypassMesh = new THREE.Mesh(bypassGeo, bypassMat);
    bypassMesh.scale.set(1, 0.55, 1.7);
    root.add(bypassMesh);
    this.dynamicRefs.bypassMesh = bypassMesh;
    this.dynamicRefs.bypassMat = bypassMat;

    // Environmental Flow Datum gauge bar along bypass channel
    const datumCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(intakeX + 0.4, intakeY + 0.25, 1.48),
      new THREE.Vector3(intakeX + (phX - intakeX) * 0.5, (intakeY + phY) * 0.5 + 0.22, 1.54),
      new THREE.Vector3(phX + 0.1, phY + 0.24, 1.48),
    ]);
    const datumGeo = new THREE.TubeGeometry(datumCurve, 20, 0.032, 8, false);
    const datumMat = new THREE.MeshBasicMaterial({ color: PALETTE.teal });
    const datumMesh = new THREE.Mesh(datumGeo, datumMat);
    root.add(datumMesh);
    this.dynamicRefs.datumMat = datumMat;

    // 6. Spillway overflow chute (activates under Wet +25% / excess flow)
    const spillCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(intakeX + 0.05, intakeY + 0.58, 0.45),
      new THREE.Vector3(intakeX + 0.65, intakeY + 0.18, 0.72),
      new THREE.Vector3(intakeX + 1.35, intakeY - 0.45, 0.95),
    ]);
    const spillGeo = new THREE.TubeGeometry(spillCurve, 18, 0.14, 10, false);
    const spillMat = new THREE.MeshLambertMaterial({
      color: PALETTE.spillway,
      transparent: true,
      opacity: 0.0,
    });
    const spillMesh = new THREE.Mesh(spillGeo, spillMat);
    spillMesh.visible = false;
    root.add(spillMesh);
    this.dynamicRefs.spillMesh = spillMesh;
    this.dynamicRefs.spillMat = spillMat;

    // Head vertical dimension guide (copper hairline)
    const headGuidePts = [
      new THREE.Vector3(-halfX - 0.55, phY + 0.15, 1.65),
      new THREE.Vector3(-halfX - 0.55, intakeY + 0.4, 1.65),
    ];
    const headGuideGeo = new THREE.BufferGeometry().setFromPoints(headGuidePts);
    const headGuide = new THREE.Line(
      headGuideGeo,
      new THREE.LineBasicMaterial({ color: PALETTE.copper })
    );
    root.add(headGuide);

    this._updateCameraPosition();
  }

  _buildTurbineRunner(THREE, turbineClass) {
    const group = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({
      color: PALETTE.runnerMetal,
      roughness: 0.3,
      metalness: 0.65,
    });
    const darkMetal = new THREE.MeshStandardMaterial({
      color: PALETTE.penstock,
      roughness: 0.4,
      metalness: 0.6,
    });

    if (turbineClass === 'Pelton') {
      // Pelton bucket wheel + spear-valve jet nozzle
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 18), darkMetal);
      hub.rotation.x = Math.PI / 2;
      group.add(hub);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const bucket = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 0.1), metal);
        bucket.position.set(Math.cos(a) * 0.25, Math.sin(a) * 0.25, 0);
        bucket.rotation.z = a;
        group.add(bucket);
      }
      const nozzle = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.22, 10), darkMetal);
      nozzle.rotation.z = -Math.PI / 2;
      nozzle.position.set(-0.36, -0.2, 0);
      group.add(nozzle);
    } else if (turbineClass === 'Kaplan') {
      // Kaplan vertical axial propeller blades + nose cone
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.46, 12), darkMetal);
      group.add(shaft);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.22, 14), darkMetal);
      cone.rotation.x = Math.PI;
      cone.position.y = -0.22;
      group.add(cone);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.03, 0.12), metal);
        blade.position.set(Math.cos(a) * 0.16, -0.06, Math.sin(a) * 0.16);
        blade.rotation.y = -a;
        blade.rotation.x = 0.42;
        group.add(blade);
      }
    } else if (turbineClass === 'Turgo') {
      // Turgo angled-jet impulse wheel
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.06, 20), darkMetal);
      disc.rotation.x = Math.PI / 2;
      group.add(disc);
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const vane = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.13, 0.12), metal);
        vane.position.set(Math.cos(a) * 0.23, Math.sin(a) * 0.23, 0.02);
        vane.rotation.z = a + 0.35;
        vane.rotation.x = 0.35;
        group.add(vane);
      }
      const jet = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.24, 10), darkMetal);
      jet.position.set(-0.32, 0.16, 0.18);
      jet.rotation.z = -1.1;
      jet.rotation.x = -0.4;
      group.add(jet);
    } else {
      // Francis spiral scroll runner with curved radial-axial vanes
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.16, 20), darkMetal);
      group.add(crown);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.035, 10, 24), metal);
      band.rotation.x = Math.PI / 2;
      band.position.y = -0.1;
      group.add(band);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        const vane = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.15), metal);
        vane.position.set(Math.cos(a) * 0.2, -0.04, Math.sin(a) * 0.2);
        vane.rotation.y = -a + 0.55;
        group.add(vane);
      }
    }
    return group;
  }

  updateScenario(scenarioState) {
    this.scenarioState = { ...this.scenarioState, ...scenarioState };
    if (this.mode === 'webgl') {
      const { bypassMesh, bypassMat, datumMat, spillMesh, spillMat } = this.dynamicRefs;
      if (bypassMesh && bypassMat) {
        const level = clamp(this.scenarioState.bypassLevelRatio ?? 1.0, 0.25, 1.45);
        bypassMesh.scale.set(1, 0.35 + level * 0.38, 1.35 + level * 0.4);
        if (this.scenarioState.ecoStress) {
          bypassMat.color.setHex(PALETTE.waterStress);
        } else if (this.scenarioState.scenario === 'wet_25') {
          bypassMat.color.setHex(PALETTE.waterWet);
        } else {
          bypassMat.color.setHex(PALETTE.waterNormal);
        }
      }
      if (datumMat) {
        datumMat.color.setHex(this.scenarioState.ecoStress ? PALETTE.copper : PALETTE.teal);
      }
      if (spillMesh && spillMat) {
        const spillRatio = clamp(this.scenarioState.spillRatio || 0, 0, 1);
        const active = spillRatio > 0.02 || this.scenarioState.scenario === 'wet_25';
        spillMesh.visible = active;
        spillMat.opacity = active ? clamp(0.45 + spillRatio * 0.5, 0.45, 0.92) : 0.0;
        spillMesh.scale.set(1, 0.8 + spillRatio * 0.9, 0.8 + spillRatio * 0.9);
      }
      this._renderWebGLFrame();
    } else if (this.mode === 'canvas2d') {
      this._renderCanvas2DFrame();
    }
  }

  resetCamera() {
    this.yaw = -0.68;
    this.pitch = 0.44;
    this.distance = 13.5;
    this._updateCameraPosition();
    if (this.mode === 'canvas2d') {
      this._renderCanvas2DFrame();
    } else if (this.mode === 'webgl') {
      this._renderWebGLFrame();
    }
  }

  _updateCameraPosition() {
    if (!this.camera) return;
    const x = this.distance * Math.cos(this.pitch) * Math.sin(this.yaw);
    const y = this.distance * Math.sin(this.pitch) + 0.8;
    const z = this.distance * Math.cos(this.pitch) * Math.cos(this.yaw);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(0, 0, 0);
  }

  _startLoop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    const reduced = prefersReducedMotion();
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      if (!reduced) {
        const speed = clamp(this.scenarioState.turbineSpeedRatio ?? 0.8, 0.1, 1.5);
        this.runnerAngle += 0.055 * speed;
        this.animTime += 0.03;
      }
      if (this.mode === 'webgl') {
        const runner = this.dynamicRefs.runner;
        if (runner) {
          const tc = this.dynamicRefs.turbineClass;
          if (tc === 'Pelton' || tc === 'Turgo') {
            runner.rotation.z = -this.runnerAngle;
          } else {
            runner.rotation.y = this.runnerAngle;
          }
        }
        this._renderWebGLFrame();
      } else if (this.mode === 'canvas2d') {
        this._renderCanvas2DFrame();
      }
      if (reduced) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    };
    tick();
  }

  _renderWebGLFrame() {
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _project3D(x, y, z, w, h) {
    // Simple yaw/pitch perspective projection for interactive Canvas2D fallback
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);

    const rx = x * cy - z * sy;
    const rz = x * sy + z * cy;
    const ry = y * cp - rz * sp;
    const pz = y * sp + rz * cp + this.distance;
    const scale = (Math.min(w, h) * 1.12) / Math.max(2, pz);
    return {
      x: w * 0.5 + rx * scale,
      y: h * 0.54 - ry * scale,
      scale,
    };
  }

  _renderCanvas2DFrame() {
    const ctx = this.ctx2d;
    if (!ctx || !this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    const m = this._deriveGeometryMetrics();

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#f4f6f7';
    ctx.fillRect(0, 0, w, h);

    // Architectural drafting grid
    ctx.strokeStyle = '#e3e8ec';
    ctx.lineWidth = 1;
    for (let gx = 20; gx < w; gx += 24) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let gy = 20; gy < h; gy += 24) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    const P = (x, y, z) => this._project3D(x, y, z, w, h);
    const halfX = m.runX * 0.45;
    const intakeY = m.dropH * 0.48;
    const phY = -m.dropH * 0.42;

    const poly = (pts, fill, stroke = '#7c7467') => {
      ctx.beginPath();
      pts.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    // Gorge rock cutaway top & front strata
    poly(
      [
        P(-halfX, intakeY + 0.3, -1.8),
        P(halfX, phY + 0.2, -1.8),
        P(halfX, phY + 0.2, 1.8),
        P(-halfX, intakeY + 0.3, 1.8),
      ],
      '#ddd6c7'
    );
    poly(
      [
        P(-halfX, intakeY + 0.3, 1.8),
        P(halfX, phY + 0.2, 1.8),
        P(halfX, phY - 1.1, 1.8),
        P(-halfX, phY - 1.1, 1.8),
      ],
      '#bfb5a2'
    );

    // Penstock pipe (graphite)
    const pStart = P(-halfX + 0.7, intakeY + 0.35, -0.7);
    const pMid = P(0, (intakeY + phY) * 0.5 + 0.1, -0.75);
    const pEnd = P(halfX - 0.9, phY + 0.42, -0.6);
    ctx.strokeStyle = '#2c3842';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pStart.x, pStart.y);
    ctx.quadraticCurveTo(pMid.x, pMid.y, pEnd.x, pEnd.y);
    ctx.stroke();

    // Intake weir
    poly(
      [
        P(-halfX + 0.55, intakeY + 0.65, -0.9),
        P(-halfX + 0.85, intakeY + 0.65, -0.9),
        P(-halfX + 0.85, intakeY + 0.65, 1.2),
        P(-halfX + 0.55, intakeY + 0.65, 1.2),
      ],
      '#dce2e7',
      '#4a5863'
    );

    // Bypass natural riverbed carrying Environmental Flow
    const stress = Boolean(this.scenarioState.ecoStress);
    const wet = this.scenarioState.scenario === 'wet_25';
    const bLevel = clamp(this.scenarioState.bypassLevelRatio ?? 1.0, 0.3, 1.4);
    const bStart = P(-halfX + 0.8, intakeY + 0.22, 1.0);
    const bEnd = P(halfX + 0.1, phY + 0.15, 1.0);
    ctx.strokeStyle = stress ? '#c84b31' : wet ? '#226a9c' : '#184e77';
    ctx.lineWidth = 4 + bLevel * 6;
    ctx.beginPath();
    ctx.moveTo(bStart.x, bStart.y);
    ctx.lineTo(bEnd.x, bEnd.y);
    ctx.stroke();

    // Eco-Flow datum dashed reference line
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = stress ? '#c84b31' : '#1f7a6e';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bStart.x, bStart.y - 5);
    ctx.lineTo(bEnd.x, bEnd.y - 5);
    ctx.stroke();
    ctx.setLineDash([]);

    // Spillway cascade under Wet +25%
    if (wet || (this.scenarioState.spillRatio || 0) > 0.02) {
      const sp0 = P(-halfX + 0.72, intakeY + 0.62, 0.45);
      const sp1 = P(-halfX + 1.65, intakeY - 0.15, 0.95);
      ctx.strokeStyle = '#4ea3d1';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(sp0.x, sp0.y);
      ctx.lineTo(sp1.x, sp1.y);
      ctx.stroke();
    }

    // Cutaway Powerhouse + Animated Turbine Runner
    const phC = P(halfX - 0.8, phY + 0.45, -0.35);
    ctx.fillStyle = '#fafbfd';
    ctx.strokeStyle = '#172026';
    ctx.lineWidth = 1.5;
    ctx.fillRect(phC.x - 24, phC.y - 22, 48, 38);
    ctx.strokeRect(phC.x - 24, phC.y - 22, 48, 38);

    // Draw matched runner icon inside cutaway powerhouse
    ctx.save();
    ctx.translate(phC.x, phC.y - 2);
    ctx.rotate(this.runnerAngle);
    ctx.strokeStyle = '#c84b31';
    ctx.fillStyle = '#d9822b';
    const blades = m.turbineClass === 'Pelton' ? 10 : m.turbineClass === 'Kaplan' ? 4 : 7;
    for (let i = 0; i < blades; i++) {
      const a = (i / blades) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * 12, Math.sin(a) * 12);
      ctx.lineWidth = m.turbineClass === 'Kaplan' ? 3 : 2;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Compact architectural callout labels
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#172026';
    ctx.fillText(`H = ${m.netHead.toFixed(0)} m · ${m.turbineClass}`, 10, 16);
    ctx.fillStyle = stress ? '#c84b31' : '#1f7a6e';
    ctx.fillText(
      stress ? t('cutaway.eco_stress') : t('cutaway.eco_ok'),
      10,
      h - 10
    );

    ctx.restore();
  }

  _bindInteractions(el) {
    if (!el) return;
    el.addEventListener('pointerdown', this._boundPointerDown);
    window.addEventListener('pointermove', this._boundPointerMove);
    window.addEventListener('pointerup', this._boundPointerUp);
    el.addEventListener('wheel', this._boundWheel, { passive: false });
    el.addEventListener('dblclick', this._boundDblClick);
  }

  _onPointerDown(e) {
    this.dragging = true;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    this.canvas?.setPointerCapture?.(e.pointerId);
  }

  _onPointerMove(e) {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    this.yaw -= dx * 0.008;
    this.pitch = clamp(this.pitch + dy * 0.006, 0.12, 1.25);
    this._updateCameraPosition();
    if (prefersReducedMotion()) {
      if (this.mode === 'webgl') this._renderWebGLFrame();
      else this._renderCanvas2DFrame();
    }
  }

  _onPointerUp() {
    this.dragging = false;
  }

  _onWheel(e) {
    e.preventDefault();
    this.distance = clamp(this.distance + e.deltaY * 0.008, 7.5, 22.0);
    this._updateCameraPosition();
    if (prefersReducedMotion()) {
      if (this.mode === 'webgl') this._renderWebGLFrame();
      else this._renderCanvas2DFrame();
    }
  }

  _observeResize() {
    if (!window.ResizeObserver) return;
    this._resizeObserver?.disconnect();
    this._resizeObserver = new ResizeObserver(() => {
      const w = Math.max(260, this.container.clientWidth || 330);
      const h = Math.max(200, this.container.clientHeight || 225);
      if (this.mode === 'webgl' && this.renderer && this.camera) {
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h, false);
        this._renderWebGLFrame();
      } else if (this.mode === 'canvas2d' && this.canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        this._renderCanvas2DFrame();
      }
    });
    this._resizeObserver.observe(this.container);
  }

  _teardownRenderer() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    if (this.canvas) {
      this.canvas.removeEventListener('pointerdown', this._boundPointerDown);
      this.canvas.removeEventListener('wheel', this._boundWheel);
      this.canvas.removeEventListener('dblclick', this._boundDblClick);
    }
    window.removeEventListener('pointermove', this._boundPointerMove);
    window.removeEventListener('pointerup', this._boundPointerUp);
    if (this.renderer) {
      try {
        this.renderer.dispose();
      } catch {
        // Ignore cleanup errors on already-lost WebGL contexts
      }
      this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
    this.canvas = null;
    this.ctx2d = null;
  }

  dispose() {
    this._teardownRenderer();
  }
}
