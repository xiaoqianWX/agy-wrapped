import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { WrappedTemplate } from "./template";
import { TokenRateTemplate, type TokenRateBrand } from "./rate-template";
import type { WrappedStats } from "../types";
import type { TokenRateChart } from "../rates";
import { loadFonts } from "./fonts";
import { layout } from "./design-tokens";
import logoBase64 from "../../assets/images/antigravity-logo.base64.txt" with { type: "text" };

const LOGO_DATA_URL = `data:image/png;base64,${logoBase64.trim()}`;

const RATE_BRAND: TokenRateBrand = {
  productName: "Antigravity",
  logoDataUrl: LOGO_DATA_URL,
  seriesColors: ["#A78BFA", "#22D3EE", "#F472B6"],
  circleTopRightOpacity: 0.18,
  circleBottomLeftOpacity: 0.14,
};

let resvgInitPromise: Promise<void> | null = null;

function ensureResvgInit(): Promise<void> {
  if (!resvgInitPromise) {
    resvgInitPromise = Bun.file(resvgWasm)
      .arrayBuffer()
      .then((buf) => initWasm(buf));
  }
  return resvgInitPromise;
}

export interface GeneratedImage {
  /** Full resolution PNG buffer for saving/clipboard */
  fullSize: Buffer;
  /** Scaled PNG buffer for terminal display (75% of full size) */
  displaySize: Buffer;
}

async function rasterizeSvg(svg: string): Promise<GeneratedImage> {
  await ensureResvgInit();
  const [fullSize, displaySize] = [1, 0.75].map((v) => {
    const resvg = new Resvg(svg, {
      fitTo: {
        mode: "zoom",
        value: v,
      },
    });
    return Buffer.from(resvg.render().asPng());
  });
  return { fullSize, displaySize };
}

export async function generateImage(stats: WrappedStats): Promise<GeneratedImage> {
  const svg = await satori(<WrappedTemplate stats={stats} logoDataUrl={LOGO_DATA_URL} />, {
    width: layout.canvas.width,
    height: layout.canvas.height,
    fonts: await loadFonts(),
  });
  return rasterizeSvg(svg);
}

export async function generateTokenRateImage(chart: TokenRateChart): Promise<GeneratedImage> {
  const svg = await satori(<TokenRateTemplate chart={chart} brand={RATE_BRAND} />, {
    width: layout.canvas.width,
    height: layout.canvas.height,
    fonts: await loadFonts(),
  });
  return rasterizeSvg(svg);
}
