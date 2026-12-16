// Local, unpacked preview. Never mutate the normal distribution or install engines.
const {build, Platform, Arch} = require('electron-builder');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const arch = Arch[process.arch];
const platform = {darwin:Platform.MAC,win32:Platform.WINDOWS}[process.platform];
if (!platform || arch == null) throw new Error('仅支持 macOS 或 Windows 本机构建。');
execFileSync('cargo',['build','--release','--locked','--manifest-path','rust/qingye-convert/Cargo.toml'],{cwd:root,stdio:'inherit'});
build({
  projectDir:root, targets: platform.createTarget('dir',arch), publish:'never',
  config:path.join(__dirname,'rust-preview-config.cjs')
}).catch(e=>{console.error(e);process.exit(1);});
