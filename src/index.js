#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { runOpenscad, getOpenscadVersion } from "./openscad.js";

const server = new McpServer({
  name: "loom-openscad",
  version: "1.0.0",
});

const COLOR_SCHEMES = [
  "Cornfield",
  "Metallic",
  "Sunset",
  "Starnight",
  "BeforeDawn",
  "Nature",
  "Daylight Gem",
  "Nocturnal Gem",
  "DeepOcean",
  "Solarized",
  "Tomorrow",
  "Tomorrow Night",
  "ClearSky",
  "Monotone",
];

const EXPORT_FORMATS = ["stl", "off", "wrl", "amf", "3mf", "dxf", "svg", "csg", "pov"];

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], isError };
}

function formatOpenscadFailure(prefix, { stderr, stdout, exitCode }) {
  const detail = (stderr || stdout || "").trim() || "(no output)";
  return `${prefix} (exit code ${exitCode}):\n${detail}`;
}

async function requireFile(inputPath) {
  const resolved = path.resolve(inputPath);
  await fs.access(resolved);
  return resolved;
}

function deriveOutputPath(inputPath, outputPath, ext) {
  if (outputPath) return path.resolve(outputPath);
  const { dir, name } = path.parse(inputPath);
  return path.join(dir, `${name}.${ext}`);
}

server.registerTool(
  "openscad-version",
  {
    title: "OpenSCAD version",
    description: "Return the installed OpenSCAD version, confirming the CLI is available.",
    inputSchema: {},
  },
  async () => {
    try {
      const version = await getOpenscadVersion();
      return textResult(version);
    } catch (err) {
      return textResult(`Failed to get OpenSCAD version: ${err.message}`, true);
    }
  }
);

server.registerTool(
  "validate-model",
  {
    title: "Validate a model",
    description:
      "Compile an OpenSCAD file without producing a visual export, to check for syntax or " +
      "geometry errors. A fast sanity check before rendering a preview.",
    inputSchema: {
      path: z.string().describe("Path to the .scad file to validate"),
    },
  },
  async ({ path: inputPath }) => {
    let resolved;
    try {
      resolved = await requireFile(inputPath);
    } catch {
      return textResult(`File not found: ${inputPath}`, true);
    }
    const result = await runOpenscad(["-o", "-", "--export-format=echo", resolved]);
    if (result.exitCode !== 0) {
      return textResult(formatOpenscadFailure(`Failed to compile ${inputPath}`, result), true);
    }
    const output = result.stderr.trim();
    return textResult(
      output
        ? `Compiled successfully. OpenSCAD output (may include warnings):\n${output}`
        : "Compiled successfully with no warnings."
    );
  }
);

server.registerTool(
  "render-preview",
  {
    title: "Render a PNG preview",
    description:
      "Render an OpenSCAD file to a PNG image so it can be visually inspected. Returns the " +
      "image inline. Use this after editing a model's source to verify it looks correct.",
    inputSchema: {
      path: z.string().describe("Path to the .scad file to render"),
      output: z
        .string()
        .optional()
        .describe("Path to save the PNG to. Defaults to the input path with a .png extension."),
      width: z.number().int().min(16).max(4096).default(800).describe("Image width in pixels"),
      height: z.number().int().min(16).max(4096).default(600).describe("Image height in pixels"),
      camera: z
        .string()
        .optional()
        .describe(
          "Camera as 'translate_x,y,z,rot_x,y,z,dist' or 'eye_x,y,z,center_x,y,z'. Omit to auto-fit."
        ),
      viewAll: z
        .boolean()
        .default(true)
        .describe("Automatically adjust the camera to fit the whole object in frame"),
      autoCenter: z.boolean().default(true).describe("Automatically center the camera on the object"),
      projection: z.enum(["ortho", "perspective"]).default("perspective"),
      colorScheme: z.enum(COLOR_SCHEMES).default("Cornfield"),
      renderMode: z
        .enum(["full", "throwntogether"])
        .default("full")
        .describe("'full' does full CSG geometry evaluation; 'throwntogether' is a fast preview"),
      view: z
        .array(z.enum(["axes", "crosshairs", "edges", "scales"]))
        .optional()
        .describe("Extra view decorations to overlay, e.g. ['axes']"),
    },
  },
  async ({
    path: inputPath,
    output,
    width,
    height,
    camera,
    viewAll,
    autoCenter,
    projection,
    colorScheme,
    renderMode,
    view,
  }) => {
    let resolved;
    try {
      resolved = await requireFile(inputPath);
    } catch {
      return textResult(`File not found: ${inputPath}`, true);
    }

    const outputPath = deriveOutputPath(resolved, output, "png");
    await fs.mkdir(path.dirname(outputPath), { recursive: true });

    const args = [
      "-o",
      outputPath,
      `--imgsize=${width},${height}`,
      `--colorscheme=${colorScheme}`,
      `--projection=${projection === "ortho" ? "o" : "p"}`,
    ];
    if (renderMode === "full") {
      args.push("--render");
    } else {
      args.push("--preview=throwntogether");
    }
    if (camera) args.push(`--camera=${camera}`);
    if (viewAll) args.push("--viewall");
    if (autoCenter) args.push("--autocenter");
    if (view && view.length) args.push(`--view=${view.join(",")}`);
    args.push(resolved);

    const result = await runOpenscad(args, { timeoutMs: 120_000 });
    if (result.exitCode !== 0) {
      return textResult(formatOpenscadFailure(`Failed to render ${inputPath}`, result), true);
    }

    let imageBuffer;
    try {
      imageBuffer = await fs.readFile(outputPath);
    } catch (err) {
      return textResult(`Render reported success but output file is missing: ${err.message}`, true);
    }

    const log = result.stderr.trim();
    const content = [
      {
        type: "image",
        data: imageBuffer.toString("base64"),
        mimeType: "image/png",
      },
      {
        type: "text",
        text: log
          ? `Rendered to ${outputPath}. OpenSCAD output (may include warnings):\n${log}`
          : `Rendered to ${outputPath}.`,
      },
    ];
    return { content };
  }
);

server.registerTool(
  "export-model",
  {
    title: "Export a model to a fabrication/interchange format",
    description:
      "Export an OpenSCAD file to STL/OFF/3MF/AMF/DXF/SVG/CSG/POV. Returns the path of the " +
      "exported file.",
    inputSchema: {
      path: z.string().describe("Path to the .scad file to export"),
      format: z.enum(EXPORT_FORMATS).default("stl"),
      output: z
        .string()
        .optional()
        .describe("Path to save the export to. Defaults to the input path with the format's extension."),
    },
  },
  async ({ path: inputPath, format, output }) => {
    let resolved;
    try {
      resolved = await requireFile(inputPath);
    } catch {
      return textResult(`File not found: ${inputPath}`, true);
    }

    const outputPath = deriveOutputPath(resolved, output, format);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });

    const result = await runOpenscad(["-o", outputPath, resolved], { timeoutMs: 180_000 });
    if (result.exitCode !== 0) {
      return textResult(formatOpenscadFailure(`Failed to export ${inputPath} as ${format}`, result), true);
    }
    const log = result.stderr.trim();
    return textResult(
      log
        ? `Exported to ${outputPath}. OpenSCAD output (may include warnings):\n${log}`
        : `Exported to ${outputPath}.`
    );
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error starting loom-openscad MCP server:", err);
  process.exit(1);
});
