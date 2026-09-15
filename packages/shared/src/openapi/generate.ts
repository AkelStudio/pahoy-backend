import { OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { registry } from "./registry.js";
import "./paths.js"; // registers endpoint paths on the registry (side effect)

const __dirname = dirname(fileURLToPath(import.meta.url));

const document = new OpenApiGeneratorV3(registry.definitions).generateDocument({
  openapi: "3.0.0",
  info: {
    title: "PaHoy API",
    version: "0.1.0",
    description: "Location-aware freelancing marketplace API (JS-idiomatic /v1 contract).",
  },
  servers: [{ url: "/v1" }],
});

const outPath = resolve(__dirname, "../../../../docs/openapi.json");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(document, null, 2) + "\n");
console.info(`OpenAPI document written to ${outPath}`);
