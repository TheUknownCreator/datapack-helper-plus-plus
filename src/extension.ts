import * as vscode from 'vscode';
import * as fs from 'fs';
import { posix } from 'path';

const DEFAULT_MAX_FORMAT_MINOR = 0x7fffffff;

type VersionFormat = [major: number, minor: number];

interface OverlayInfo {
  folder: string;
  uri: vscode.Uri;
  format: [min_format: VersionFormat, max_format: VersionFormat];
}

interface OverlayedFileInfo {
  name: string;
  resource_path: string;
  overlays: OverlayInfo[];
}

async function uriIsType(uri: vscode.Uri, type: vscode.FileType = vscode.FileType.File) {
  try {
    return (await vscode.workspace.fs.stat(uri)).type & type;
  }
  catch {
    return false;
  }
}

function getFormatArray(format: number | [number, number], max: boolean = false): [number, number] {
  return typeof format === 'number' ? [format, max ? DEFAULT_MAX_FORMAT_MINOR : 0] : format;
}

function getOverlayFormat(overlay: any): [[number, number], [number, number]] {
  let min_format: [number, number] = [-1, -1];
  let max_format: [number, number] = [-1, -1];
  if (overlay.max_format) {
    max_format = getFormatArray(overlay.max_format, true);
  }
  if (overlay.min_format) {
    min_format = getFormatArray(overlay.min_format);
  }
  let supported_formats = overlay.supported_formats ? overlay.supported_formats : (overlay.formats ? overlay.formats : null);
  if (supported_formats != null) {
    if (typeof supported_formats === 'number') {
      min_format = supported_formats < min_format[0] ? [supported_formats, 0] : min_format;
      max_format = supported_formats > max_format[0] ? [supported_formats, DEFAULT_MAX_FORMAT_MINOR] : max_format;
    } else if (supported_formats.min_inclusive) {
      min_format = supported_formats.min_inclusive < min_format[0] ? [supported_formats.min_inclusive, 0] : min_format;
      max_format = supported_formats.max_inclusive > max_format[0] ? [supported_formats.max_inclusive, DEFAULT_MAX_FORMAT_MINOR] : max_format;
    } else {
      min_format = supported_formats[0] < min_format[0] ? [supported_formats[0], 0] : min_format;
      max_format = supported_formats[1] > max_format[0] ? [supported_formats[1], DEFAULT_MAX_FORMAT_MINOR] : max_format;
    }
  }
  if (overlay.pack_format && min_format[0] == -1) {
    return [[overlay.pack_format, 0], [overlay.pack_format, DEFAULT_MAX_FORMAT_MINOR]];
  }
  return [min_format, max_format];
}

function getHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const mediaUri = (file: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', file)).toString();

  const htmlPath = vscode.Uri.joinPath(extensionUri, 'res', 'webview', 'timeline.html').fsPath;
  const html = fs.readFileSync(htmlPath, 'utf-8');

  const values: Record<string, string> = {
    nonce,
    // cspSource: webview.cspSource,
    // styleUri: mediaUri('timeline.css'),
    // scriptUri: mediaUri('timeline.js'),
    // zoomOut: escapeHtml(vscode.l10n.t('Zoom Out (Ctrl+MouseWheelDown)')),
    // zoomIn: escapeHtml(vscode.l10n.t('Zoom In (Ctrl+MouseWheelUp)')),
    // reset: escapeHtml(vscode.l10n.t('Reset')),
  };

  return html.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '');
}

class OverlayTimelineProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'datapack-helper-plus-plus.overlayTimeline';

  private context: vscode.ExtensionContext;
  private view?: vscode.WebviewView;
  private files: OverlayedFileInfo[];
  private selected_index: number;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.files = [];
    this.selected_index = -1;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'res')]
    };
    view.webview.html = getHtml(view.webview, this.context.extensionUri);

    view.webview.onDidReceiveMessage(msg => {
      try {
        if (msg?.type === 'ready') {
          if (this.files[0]) this.postData();
        } else if (msg?.type === 'open') {
          vscode.window.showTextDocument(this.getFileUri(msg.index), { preview: Boolean(msg.preview), preserveFocus: true });
        } else if (msg?.type === 'compare') {
          vscode.commands.executeCommand('vscode.diff', this.getFileUri(msg.left), this.getFileUri(msg.right));
        } else {
          console.log(msg)
        }
      } catch (e) {
        vscode.window.showErrorMessage((e as Error).message)
      }
    });

    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
      }
    });
  }

  async displayOverlayedFileInfo(file_info: OverlayedFileInfo, index: number): Promise<void> {
    await vscode.commands.executeCommand('setContext', 'datapack-helper-plus-plus.timelineVisible', true);
    this.files = [file_info];
    this.selected_index = index;
    if (this.view) {
      this.view.description = file_info.name;
    }
    this.postData();
    await vscode.commands.executeCommand('datapack-helper-plus-plus.overlayTimeline.focus');
  }

  private postData(): void {
    const file = this.files[0];
    this.view?.webview.postMessage({
      type: 'setData',
      title: file?.resource_path,
      description: file?.overlays[0]?.uri.fsPath,
      fileList: [],
      selected: file?.overlays.length > 0 ? this.selected_index : -1,
      items: (file?.overlays ?? []).map(o => ({
        label: o.folder,
        title: `${o.uri.fsPath}\n` +
          `[${o.format[0][0]}, ${o.format[0][1]}] → [${o.format[1][0]}, ${o.format[1][1]}]`,
        min: o.format[0],
        max: o.format[1]
      }))
    });
  }

  private getFileUri(index: any): vscode.Uri {
    let file;
    if (Number.isInteger(index) && (file = this.files[0].overlays[index])) {
      return file.uri;
    }
    throw new Error(`File at index ${String(index)} not found.`);
  }
}

export function activate(context: vscode.ExtensionContext) {
  // console.log('Congratulations, your extension "datapack-helper-plus-plus" is now active!');
  const provider = new OverlayTimelineProvider(context);

  const disposable = vscode.commands.registerCommand('datapack-helper-plus-plus.showOverlays', async (uri: vscode.Uri) => {
    if (uri === null || uri === undefined) {
      vscode.window.showErrorMessage('You cannot run this command here.');
      return;
    }

    console.log('Trying to display overlays for file "%s"...', uri.fsPath);
    let dir = vscode.Uri.joinPath(uri, '..');
    let datapack_root_dir = null;
    let pack_meta_uri = null;
    let relative_resource_location = posix.basename(uri.path);
    while (true) {
      try {
        if (await uriIsType(vscode.Uri.joinPath(dir, 'data')), vscode.FileType.Directory) {
          const candidate = vscode.Uri.joinPath(dir, 'pack.mcmeta');
          if (await uriIsType(candidate)) {
            console.log('Found pack.mcmeta at "%s".', candidate.fsPath);
            if (!relative_resource_location.startsWith('data/') && !relative_resource_location.startsWith('assets/')) {
              relative_resource_location = relative_resource_location.substring(relative_resource_location.indexOf('/') + 1);
            }
            console.log('Relative resource location: %s', relative_resource_location);
            datapack_root_dir = dir;
            pack_meta_uri = candidate;
            break;
          }
        }
      } catch {
      }
      const parent = vscode.Uri.joinPath(dir, '..');
      if (parent.path === dir.path) {
        vscode.window.showErrorMessage('Failed to find "pack.mcmeta".');
        return;
      }
      relative_resource_location = posix.basename(dir.path) + '/' + relative_resource_location;
      dir = parent;
    }
    let pack_meta = null;
    try {
      const text = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(pack_meta_uri));
      pack_meta = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) {
        vscode.window.showErrorMessage('pack.mcmeta JSON format error: ${error.message}');
      } else {
        vscode.window.showErrorMessage('Failed to read "pack.mcmeta".');
      }
    }

    let file_info: OverlayedFileInfo = { name: posix.basename(uri.path), resource_path: relative_resource_location, overlays: [] };
    let opened_overlay_index = -1;
    let overlay_path = vscode.Uri.joinPath(datapack_root_dir, relative_resource_location);
    if (await uriIsType(overlay_path)) {
      file_info.overlays.push({ folder: "[default]", uri: overlay_path, format: getOverlayFormat(pack_meta.pack) })
      if (overlay_path.path == uri.path) {
        opened_overlay_index = file_info.overlays.length - 1;
      }
    }
    for (let o of pack_meta.overlays.entries) {
      overlay_path = vscode.Uri.joinPath(datapack_root_dir, o.directory, relative_resource_location);
      if (await uriIsType(overlay_path)) {
        o.min_format
        file_info.overlays.push({ folder: o.directory, uri: overlay_path, format: getOverlayFormat(o) });
        if (overlay_path.path == uri.path) {
          opened_overlay_index = file_info.overlays.length - 1;
        }
      }
    }
    console.log("Found %d overlay(s):", file_info.overlays.length);
    file_info.overlays.forEach(o => {
      console.log('\t[%d, %d] -> [%d, %d], %s', o.format[0][0], o.format[0][1], o.format[1][0], o.format[1][1], o.uri.fsPath);
    });

    await provider.displayOverlayedFileInfo(file_info, opened_overlay_index);
  });

  context.subscriptions.push(vscode.window.registerWebviewViewProvider(OverlayTimelineProvider.viewType, provider, {
    webviewOptions: { retainContextWhenHidden: true }
  }), disposable);
}

// This method is called when your extension is deactivated
export function deactivate() { }
