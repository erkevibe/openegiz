import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PanelProps } from '@grafana/data';
import { t } from '@grafana/i18n';
import { locationService } from '@grafana/runtime';
import { useTheme2 } from '@grafana/ui';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { isBinding, resolveBindingValues } from './bindings';
import { disposeModel, resolveSceneUrl, SceneView, type Options } from './scene';

type State = 'loading' | 'ready' | 'error';
type Failure = 'url' | 'webgl' | 'compression' | 'load';
const compression = /KHR_draco_mesh_compression|EXT_meshopt_compression|KHR_meshopt_compression|DRACOLoader|MeshoptDecoder/i;
const originalNodeName = '__openegizOriginalNodeName';
const noBindings: Options['bindings'] = [];

export function ScenePanel({ options, data, width, height }: PanelProps<Options>) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView>();
  const pointer = useRef<{ id: number; x: number; y: number; dragged: boolean }>();
  const [state, setState] = useState<State>('loading');
  const [error, setError] = useState<Failure>();
  const [progress, setProgress] = useState<number>();
  const [duplicates, setDuplicates] = useState<string[]>([]);
  const [tooltip, setTooltip] = useState<{
    x: number; y: number; node: string; thingId: string; value?: number;
  }>();
  const theme = useTheme2();
  const bindings = useMemo(() => (options.bindings ?? noBindings).filter(isBinding), [options.bindings]);
  const values = useMemo(() => resolveBindingValues(data.series, bindings), [bindings, data]);

  useEffect(() => {
    const element = host.current!;
    let alive = true;
    element.dataset.boundNodes = '0';
    setState('loading');
    setProgress(undefined);
    setDuplicates([]);
    setTooltip(undefined);
    const fail = (reason: Failure) => {
      setError(reason);
      setState('error');
    };
    const url = resolveSceneUrl(options.sceneUrl ?? '', document.baseURI);
    if (!url) {
      fail('url');
      return;
    }
    let scene: SceneView;
    try {
      scene = new SceneView(element);
      view.current = scene;
    } catch {
      fail('webgl');
      return;
    }
    const loader = new GLTFLoader();
    loader.register((parser) => ({
      name: 'OpenEgizSceneMetadata',
      beforeRoot: async () => {
        const extensions = [...(parser.json.extensionsUsed ?? []), ...(parser.json.extensionsRequired ?? [])];
        if (extensions.some((extension: string) => compression.test(extension))) {
          throw new Error('KHR_draco_mesh_compression or EXT_meshopt_compression');
        }
        // GLTFLoader sanitizes and uniquifies Object3D.name. Keep the authored
        // name in extras so it also survives copies of nodes shared across scenes.
        for (const node of parser.json.nodes ?? []) {
          node.extras = { ...node.extras, [originalNodeName]: node.name ?? '' };
        }
      },
    }));
    loader.load(url, (gltf) => {
      if (!alive) {
        disposeModel(...gltf.scenes);
        return;
      }
      scene.load(gltf.scene, gltf.scenes, (node) => node.userData[originalNodeName]);
      setState('ready');
    }, (event) => {
      if (alive && event.lengthComputable && event.total > 0) {
        setProgress(Math.floor(100 * event.loaded / event.total));
      }
    }, (cause) => {
      if (alive) {
        fail(compression.test(String(cause)) ? 'compression' : 'load');
      }
    });
    return () => {
      alive = false;
      view.current = undefined;
      scene.dispose();
    };
  }, [options.sceneUrl]);

  useEffect(() => {
    view.current?.resize();
  }, [width, height]);

  useLayoutEffect(() => {
    if (state === 'ready') {
      view.current?.fit(options.camera);
    }
  }, [state, options.camera]);

  useEffect(() => {
    const color = options.background === 'transparent' ? null :
      options.background === 'color' && options.backgroundColor
        ? // The picker may return a Grafana palette name such as 'dark-blue'.
          theme.visualization.getColorByName(options.backgroundColor)
        : theme.colors.background.primary;
    view.current?.setBackground(color);
  }, [options.sceneUrl, options.background, options.backgroundColor, theme]);

  useLayoutEffect(() => {
    if (state === 'ready') {
      setDuplicates(view.current?.apply(bindings, values) ?? []);
      setTooltip(undefined);
    }
  }, [state, bindings, values]);

  const hit = (event: React.PointerEvent) => {
    const rect = host.current!.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    return { x, y, match: view.current?.hit(x, y) };
  };
  const messages = {
    url: t('gltf.invalid-url', 'Enter an HTTP(S) URL or same-origin path to a .glb or .gltf file.'),
    webgl: t('gltf.webgl-error', 'Could not start WebGL for the 3D Scene.'),
    compression: t('gltf.compression-error', 'DRACO and meshopt compression are not supported. Export the 3D Scene without compression.'),
    load: t('gltf.load-error', 'Could not load the 3D Scene. Check the file and whether your browser can access it.'),
  };

  return (
    <div style={{ position: 'relative', width, height, overflow: 'hidden' }}>
      <div
        ref={host}
        data-testid="gltf-scene"
        data-state={state}
        style={{ width: '100%', height: '100%' }}
        onPointerDown={(event) => {
          if (event.button === 0) {
            pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
          }
          setTooltip(undefined);
        }}
        onPointerMove={(event) => {
          const start = pointer.current;
          if (start && start.id === event.pointerId) {
            start.dragged ||= Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5;
          }
          if (event.buttons === 0) {
            const { x, y, match } = hit(event);
            view.current?.render();
            setTooltip(match && { x, y, node: match.binding.node, thingId: match.binding.thingId, value: match.value });
          }
        }}
        onPointerCancel={() => { pointer.current = undefined; }}
        onPointerLeave={() => setTooltip(undefined)}
        onPointerUp={(event) => {
          const start = pointer.current;
          pointer.current = undefined;
          if (!start || start.id !== event.pointerId || start.dragged ||
              Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
            return;
          }
          const { match } = hit(event);
          view.current?.select(match?.node);
          const variable = (options.selectionVariable ?? 'twin').trim();
          if (match && variable) {
            locationService.partial({ ['var-' + variable]: match.binding.thingId }, true);
          }
        }}
      />
      {state !== 'ready' && (
        <div role={state === 'error' ? 'alert' : 'status'} style={{ position: 'absolute', top: 8, left: 8 }}>
          {state === 'error' && error ? messages[error] : progress === undefined
            ? t('gltf.loading', 'Loading 3D Scene…')
            : t('gltf.progress', 'Loading 3D Scene… {{progress}}%', { progress, interpolation: { escapeValue: false } })}
        </div>
      )}
      {state === 'ready' && duplicates.length > 0 && (
        <div role="status" style={{ position: 'absolute', bottom: 8, left: 8, pointerEvents: 'none',
          background: theme.colors.background.secondary, padding: 4 }}>
          {t('gltf.duplicate-nodes', 'Duplicate node names (using the first): {{names}}', { names: duplicates.join(', '), interpolation: { escapeValue: false } })}
        </div>
      )}
      {tooltip && (
        <div style={{ position: 'absolute', left: Math.max(0, Math.min(tooltip.x + 12, width - 180)),
          top: Math.max(0, Math.min(tooltip.y + 12, height - 80)), maxWidth: 168, overflowWrap: 'anywhere',
          pointerEvents: 'none', padding: 6, background: theme.colors.background.secondary }}>
          <strong>{tooltip.node}</strong>
          <div>{t('gltf.tooltip-twin', 'Twin: {{thingId}}', { thingId: tooltip.thingId, interpolation: { escapeValue: false } })}</div>
          <div>{tooltip.value === undefined
            ? t('gltf.no-value', 'No Telemetry value')
            : t('gltf.tooltip-value', 'Value: {{value}}', { value: tooltip.value, interpolation: { escapeValue: false } })}</div>
        </div>
      )}
    </div>
  );
}
