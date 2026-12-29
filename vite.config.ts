import { resolve } from "node:path";
import { defineConfig } from "vite";

// 入口は 2 つ: ドメイン直下の紹介ページ（/）と、森そのもの（/play/）
// 置き場所がドメインの直下でないとき（GitHub Pages の /eluna/ など）は、ELUNA_BASE で渡す。
// 手元の開発と、独自ドメインの直下に置くときは "/" のまま。
export default defineConfig({
  base: process.env.ELUNA_BASE || "/",
  server: { port: 5183, strictPort: false, host: true },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        play: resolve(__dirname, "play/index.html"),
      },
    },
  },
});
