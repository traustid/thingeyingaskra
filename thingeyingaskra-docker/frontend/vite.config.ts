import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";

const TREES_DIR = path.resolve(__dirname, "../../trees_by_id");

function serveExternalTreesPlugin() {
  return {
	name: "serve-external-trees",
	configureServer(server) {
	  server.middlewares.use("/trees_by_id", (req, res, next) => {
		const cleanUrl = (req.url || "/").split("?")[0];
		const relPath = decodeURIComponent(cleanUrl).replace(/^\/+/, "");
		const filePath = path.resolve(TREES_DIR, relPath);

		// Prevent path traversal outside TREES_DIR
		if (!filePath.startsWith(TREES_DIR + path.sep) && filePath !== TREES_DIR) {
		  res.statusCode = 403;
		  res.end("Forbidden");
		  return;
		}

		if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
		  next();
		  return;
		}

		res.setHeader("Content-Type", "application/json; charset=utf-8");
		fs.createReadStream(filePath).pipe(res);
	  });
	},
  };
}

export default defineConfig({
	plugins: [tailwindcss(), reactRouter(), serveExternalTreesPlugin()],
	resolve: {
		tsconfigPaths: true,
	},
	server: {
		fs: {
			allow: [".", TREES_DIR],
		},
	},
});