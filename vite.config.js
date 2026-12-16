import { defineConfig } from 'vite';
import { resolve } from 'path';

const pixelpainterStaticRoute = () => {
  const rewriteMiddleware = (req, _res, next) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath === '/pixelpainter' || urlPath === '/pixelpainter/') {
      req.url = '/pixelpainter/index.html';
    }
    next();
  };

  return {
    name: 'pixelpainter-static-route',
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
  plugins: [pixelpainterStaticRoute()],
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
