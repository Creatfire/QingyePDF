const path = require('node:path');
const root = path.resolve(__dirname,'..');
const cfg = require('../package.json').build;
module.exports = {
    ...cfg,
    directories:{...cfg.directories,output:'dist/rust-preview'},
    electronDist:path.join(root,'node_modules/electron/dist'),
    extraMetadata:{...cfg.extraMetadata,qingyeRustOnly:true},
    mac:{...cfg.mac, identity:null},
    extraResources:cfg.extraResources.filter(r=>!['pandoc','libreoffice'].includes(r.to))
  };
