import React from 'react';
import { PanelPlugin, type PanelProps } from '@grafana/data';
import { t } from '@grafana/i18n';
import { ScenePanel } from './ScenePanel';
import { BindingsEditor, CameraEditor } from './editors';
import { I18nGate } from './i18n/I18nGate';
import { initI18n } from './i18n/init';
import type { Options } from './scene';

// Start loading translations as soon as the module loads (never awaited here:
// Grafana loads plugin modules as synchronous AMD factories). Grafana builds
// the option names once; when that happens before a Kazakh override catalog has
// loaded, those few names fall back to English. Custom editors and the panel
// itself always render in the active language.
void initI18n();

function Panel(props: PanelProps<Options>) {
  return (
    <I18nGate>
      <ScenePanel {...props} />
    </I18nGate>
  );
}

export const plugin = new PanelPlugin<Options>(Panel).setPanelOptions((builder) =>
  builder
    .addTextInput({ path: 'sceneUrl', name: t('gltf.options.scene-url', '3D Scene URL'), defaultValue: '' })
    .addRadio({
      path: 'background',
      name: t('gltf.options.background', 'Background'),
      defaultValue: 'theme',
      settings: {
        options: [
          { value: 'theme', label: t('gltf.options.background-theme', 'Theme') },
          { value: 'transparent', label: t('gltf.options.background-transparent', 'Transparent') },
          { value: 'color', label: t('gltf.options.background-color-choice', 'Color') },
        ],
      },
    })
    .addColorPicker({
      path: 'backgroundColor',
      name: t('gltf.options.background-color', 'Background color'),
      defaultValue: '#15191f',
      showIf: (options) => options.background === 'color',
    })
    .addCustomEditor({ id: 'camera', path: 'camera', name: t('gltf.options.camera', 'Camera'), editor: CameraEditor })
    .addTextInput({
      path: 'selectionVariable',
      name: t('gltf.options.selection-variable', 'Selection variable'),
      description: t('gltf.options.selection-variable-help', 'Dashboard variable set to the Twin ID of a clicked node.'),
      defaultValue: 'twin',
    })
    .addCustomEditor({
      id: 'bindings',
      path: 'bindings',
      name: t('gltf.options.bindings', 'Bindings'),
      defaultValue: [],
      editor: BindingsEditor,
    })
);
