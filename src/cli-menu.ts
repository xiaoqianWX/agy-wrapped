// Shared post-card interactive action menu for wrapped CLIs.
// Replaces sequential confirm() prompts with a single looping select menu where
// completed actions stay visible with a checkmark and are disabled so they can't be repeated.

import * as p from "@clack/prompts";
import { join } from "node:path";
import os from "node:os";
import readline from "node:readline";
import { copyImageToClipboard } from "./clipboard";
import type { GeneratedImage } from "./image/generator";
import { displayInTerminal, getTerminalName } from "./terminal/display";
import { openExternal } from "./web/open";

export type CardActionId =
  | "save-wrapped"
  | "show-rate"
  | "save-rate"
  | "copy-wrapped"
  | "dashboard"
  | "share"
  | "done";

export interface MenuOption {
  value: CardActionId;
  label: string;
  hint: string;
  disabled?: boolean;
}

export interface ActionMenuState {
  wrappedSaved: boolean;
  hasRateImage: boolean;
  rateSaved: boolean;
  dashboardOpened: boolean;
  shared: boolean;
  clipboardCard: "wrapped" | "rate" | null;
}

export interface ActionMenuConfig {
  wrappedFilename: string;
  rateFilename: string;
  hasTokenRate: boolean;
  dashboardHint: string;
}

export interface CardActionMenuOptions extends ActionMenuConfig {
  wrappedImage: GeneratedImage;
  wrappedCopied: boolean;
  generateRateImage: () => Promise<GeneratedImage>;
  openDashboard: () => Promise<boolean>;
  tweetUrl: string;
}

export function buildActionMenuOptions(
  state: ActionMenuState,
  config: ActionMenuConfig
): MenuOption[] {
  const options: MenuOption[] = [
    {
      value: "save-wrapped",
      label: "Save wrapped card",
      hint: state.wrappedSaved ? "saved" : `~/${config.wrappedFilename}`,
      disabled: state.wrappedSaved,
    },
  ];

  if (config.hasTokenRate) {
    options.push({
      value: "show-rate",
      label: "Token rate card",
      hint: state.hasRateImage ? "shown" : "daily tokens/s chart, preview + copy",
      disabled: state.hasRateImage,
    });
  }

  if (state.hasRateImage) {
    options.push({
      value: "save-rate",
      label: "Save token rate card",
      hint: state.rateSaved ? "saved" : `~/${config.rateFilename}`,
      disabled: state.rateSaved,
    });
    options.push({
      value: "copy-wrapped",
      label: "Copy wrapped card",
      hint: state.clipboardCard === "wrapped" ? "in clipboard" : "restore wrapped card to clipboard",
      disabled: state.clipboardCard === "wrapped",
    });
  }

  options.push({
    value: "dashboard",
    label: "Open web dashboard",
    hint: state.dashboardOpened ? "opened" : config.dashboardHint,
    disabled: state.dashboardOpened,
  });

  const shareHint = state.shared
    ? "opened"
    : state.clipboardCard === "rate"
    ? "clipboard: token rate card"
    : state.clipboardCard === "wrapped"
    ? "clipboard: wrapped card"
    : "attach your saved image";

  options.push({
    value: "share",
    label: "Share on X",
    hint: shareHint,
    disabled: state.shared,
  });

  options.push({
    value: "done",
    label: "Done",
    hint: "Esc",
    disabled: false,
  });

  return options;
}

export function findNextEnabledIndex(
  options: readonly MenuOption[],
  startIndex: number,
  delta: 1 | -1
): number {
  const len = options.length;
  if (len === 0) return -1;
  for (let step = 1; step <= len; step++) {
    const idx = (((startIndex + delta * step) % len) + len) % len;
    if (!options[idx].disabled) return idx;
  }
  return -1;
}

export function pickNextFocus(
  lastAction: CardActionId,
  state: ActionMenuState,
  config: ActionMenuConfig
): CardActionId {
  switch (lastAction) {
    case "show-rate":
      return state.hasRateImage && !state.rateSaved ? "save-rate" : "done";
    case "save-rate":
      if (!state.wrappedSaved) return "save-wrapped";
      if (!state.dashboardOpened) return "dashboard";
      return "done";
    case "save-wrapped":
      if (config.hasTokenRate && !state.hasRateImage) return "show-rate";
      if (state.hasRateImage && !state.rateSaved) return "save-rate";
      if (!state.dashboardOpened) return "dashboard";
      return "done";
    case "copy-wrapped":
      return !state.shared ? "share" : "done";
    case "dashboard":
    case "share":
    case "done":
      return "done";
  }
}

function useAnsiColor(): boolean {
  return !process.env.NO_COLOR && process.env.TERM !== "dumb";
}

function ansi(code: string, text: string): string {
  return useAnsiColor() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

const fmt = {
  dim: (s: string) => ansi("2", s),
  gray: (s: string) => ansi("90", s),
  cyan: (s: string) => ansi("36", s),
  green: (s: string) => ansi("32", s),
  red: (s: string) => ansi("31", s),
};

async function selectMenu(
  message: string,
  options: readonly MenuOption[],
  initialValue: CardActionId
): Promise<CardActionId | null> {
  let cursor = options.findIndex((o) => o.value === initialValue && !o.disabled);
  if (cursor === -1) {
    cursor = options.findIndex((o) => !o.disabled);
  }
  if (cursor === -1) return null;

  const stdin = process.stdin;
  const stdout = process.stdout;
  const isUnicode = process.platform !== "win32" || Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM);
  const sym = {
    active: isUnicode ? "◆" : "*",
    submit: isUnicode ? "◇" : "o",
    cancel: isUnicode ? "■" : "x",
    bar: isUnicode ? "│" : "|",
    end: isUnicode ? "└" : "—",
    radioOn: isUnicode ? "●" : ">",
    radioOff: isUnicode ? "○" : " ",
    done: isUnicode ? "✓" : "+",
  };

  let prevLineCount = 0;

  const buildFrame = (phase: "active" | "submit" | "cancel"): string => {
    const topBar = fmt.gray(sym.bar);
    if (phase === "submit") {
      const chosen = options[cursor];
      return `${topBar}\n${fmt.green(sym.submit)}  ${message}\n${topBar}  ${fmt.dim(chosen.label)}\n`;
    }
    if (phase === "cancel") {
      return `${topBar}\n${fmt.red(sym.cancel)}  ${message}\n${topBar}\n`;
    }

    const rail = fmt.cyan(sym.bar);
    const lines = [`${topBar}`, `${fmt.cyan(sym.active)}  ${message}`];
    for (let i = 0; i < options.length; i++) {
      const opt = options[i];
      if (opt.disabled) {
        const suffix = opt.hint ? ` ${fmt.dim(`(${opt.hint})`)}` : "";
        lines.push(`${rail}  ${fmt.green(sym.done)} ${fmt.dim(opt.label)}${suffix}`);
      } else if (i === cursor) {
        const suffix = opt.hint ? ` ${fmt.dim(`(${opt.hint})`)}` : "";
        lines.push(`${rail}  ${fmt.green(sym.radioOn)} ${opt.label}${suffix}`);
      } else {
        lines.push(`${rail}  ${fmt.dim(sym.radioOff)} ${fmt.dim(opt.label)}`);
      }
    }
    lines.push(fmt.cyan(sym.end));
    return lines.join("\n");
  };

  const render = (phase: "active" | "submit" | "cancel") => {
    if (prevLineCount > 0) {
      if (prevLineCount > 1) {
        stdout.write(`\x1b[${prevLineCount - 1}A`);
      }
      stdout.write("\r\x1b[J");
    }
    const frame = buildFrame(phase);
    stdout.write(frame);
    prevLineCount = frame.split("\n").length;
  };

  return new Promise<CardActionId | null>((resolve) => {
    readline.emitKeypressEvents(stdin);
    const wasRaw = Boolean(stdin.isRaw);
    if (stdin.isTTY) {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdout.write("\x1b[?25l");
    render("active");

    const finish = (result: CardActionId | null, phase: "submit" | "cancel") => {
      stdin.off("keypress", onKeypress);
      if (stdin.isTTY) {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
      render(phase);
      stdout.write("\x1b[?25h");
      resolve(result);
    };

    const onKeypress = (str: string, key?: readline.Key) => {
      const name = key?.name;
      if (key?.ctrl && name === "c") {
        finish(null, "cancel");
        return;
      }
      if (name === "escape") {
        finish(null, "cancel");
        return;
      }
      if (name === "return" || name === "enter") {
        finish(options[cursor].value, "submit");
        return;
      }
      if (name === "up" || name === "left" || str === "k") {
        const next = findNextEnabledIndex(options, cursor, -1);
        if (next !== -1 && next !== cursor) {
          cursor = next;
          render("active");
        }
        return;
      }
      if (name === "down" || name === "right" || str === "j") {
        const next = findNextEnabledIndex(options, cursor, 1);
        if (next !== -1 && next !== cursor) {
          cursor = next;
          render("active");
        }
      }
    };

    stdin.on("keypress", onKeypress);
  });
}

export async function runCardActionMenu(options: CardActionMenuOptions): Promise<void> {
  if (!process.stdin.isTTY) {
    return;
  }

  const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const state: ActionMenuState = {
    wrappedSaved: false,
    hasRateImage: false,
    rateSaved: false,
    dashboardOpened: false,
    shared: false,
    clipboardCard: options.wrappedCopied ? "wrapped" : null,
  };

  let rateImage: GeneratedImage | null = null;
  let focus: CardActionId = "save-wrapped";

  while (true) {
    const menuOptions = buildActionMenuOptions(state, options);
    const initialValue = menuOptions.some((o) => o.value === focus && !o.disabled)
      ? focus
      : menuOptions.find((o) => !o.disabled)?.value ?? "done";

    const action = await selectMenu("What would you like to do?", menuOptions, initialValue);
    if (action === null || action === "done") {
      return;
    }

    switch (action) {
      case "save-wrapped": {
        const path = join(homeDir, options.wrappedFilename);
        try {
          await Bun.write(path, options.wrappedImage.fullSize);
          state.wrappedSaved = true;
          p.log.success(`Saved wrapped card to ${path}`);
        } catch (error) {
          p.log.error(`Failed to save: ${error}`);
        }
        break;
      }

      case "show-rate": {
        const spinner = p.spinner();
        spinner.start("Generating token rate card...");
        try {
          rateImage = await options.generateRateImage();
          state.hasRateImage = true;
          spinner.stop("Token rate card ready!");

          const displayed = await displayInTerminal(rateImage.displaySize);
          if (!displayed) {
            p.log.info(`Terminal (${getTerminalName()}) doesn't support inline images`);
          }

          const { success, error } = await copyImageToClipboard(
            rateImage.fullSize,
            options.rateFilename
          );
          if (success) {
            state.clipboardCard = "rate";
            p.log.success("Copied token rate card to clipboard!");
          } else {
            p.log.warn(`Clipboard unavailable: ${error}`);
            p.log.info("You can save the image to disk instead.");
          }
        } catch (error) {
          spinner.stop("Failed to generate token rate card", 2);
          p.log.error(`Error generating token rate card: ${error}`);
        }
        break;
      }

      case "save-rate": {
        if (!rateImage) break;
        const path = join(homeDir, options.rateFilename);
        try {
          await Bun.write(path, rateImage.fullSize);
          state.rateSaved = true;
          p.log.success(`Saved token rate card to ${path}`);
        } catch (error) {
          p.log.error(`Failed to save: ${error}`);
        }
        break;
      }

      case "copy-wrapped": {
        const { success, error } = await copyImageToClipboard(
          options.wrappedImage.fullSize,
          options.wrappedFilename
        );
        if (success) {
          state.clipboardCard = "wrapped";
          p.log.success("Copied wrapped card to clipboard!");
        } else {
          p.log.warn(`Clipboard unavailable: ${error}`);
        }
        break;
      }

      case "dashboard": {
        const opened = await options.openDashboard();
        if (opened) {
          state.dashboardOpened = true;
        }
        break;
      }

      case "share": {
        const opened = await openExternal(options.tweetUrl);
        state.shared = true;
        if (opened) {
          p.log.success("Opened X in your browser.");
        } else {
          p.log.warn("Couldn't open browser. Copy this URL:");
          p.log.info(options.tweetUrl);
        }
        if (state.clipboardCard === "rate") {
          p.log.info("Press CMD / CTRL + V to paste the token rate card.");
        } else {
          p.log.info("Press CMD / CTRL + V to paste the image.");
        }
        break;
      }
    }

    focus = pickNextFocus(action, state, options);
  }
}
