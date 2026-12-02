// pm2 konfiguratsiyasi. package.json "type": "module" bo'lgani uchun fayl .cjs kengaytmasida.
const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'ar-album',
      script: 'server/index.js',
      // .env fayli shu papkadan o'qiladi (--env-file-if-exists nisbiy yo'l bilan ishlaydi)
      cwd: path.resolve(__dirname, '..'),
      node_args: '--env-file-if-exists=.env',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '500M',
      time: true,
    },
  ],
};
