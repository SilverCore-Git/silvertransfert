import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { version } from './package.json';

// https://vite.dev/config/
export default defineConfig({
  // Version et commit (GIT_SHA fourni par le CI) affichés dans la console
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_COMMIT__: JSON.stringify((process.env.GIT_SHA || 'dev').slice(0, 7)),
  },
  plugins: [
    vue({ template: { compilerOptions: { isCustomElement: tag => tag === 'cap-widget' } } }),
    tailwindcss()
  ],
  // Remplacé par nginx à chaque réponse (nginx.conf) : le widget Cap en a besoin
  html: { cspNonce: '__CSP_NONCE__' },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src')
    }
  }
})
