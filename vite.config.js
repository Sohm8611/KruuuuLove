import { defineConfig } from 'vite';
import { resolve } from 'path';

const staticSubrouteMiddleware = () => {
  const rewriteMiddleware = (req, _res, next) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath === '/pixelpainter' || urlPath === '/pixelpainter/') {
      req.url = '/pixelpainter/index.html';
    } else if (urlPath === '/ascii-pixel' || urlPath === '/ascii-pixel/') {
      req.url = '/ascii-pixel/index.html';
    }
    next();
  };

  return {
    name: 'static-subroute-rewrite',
    configureServer(server) {
      server.middlewares.use(rewriteMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewriteMiddleware);
    }
  };
};

export default defineConfig({
  root: '.',
  plugins: [staticSubrouteMiddleware()],
  optimizeDeps: {
    exclude: ['@supabase/supabase-js']
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        kingdom: resolve(__dirname, 'kingdom/index.html')
      }
    }
  },
  server: {
    port: 5173,
    open: false,
    host: true
  }
});
