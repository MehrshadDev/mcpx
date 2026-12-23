import fs from "node:fs";
import path from "node:path";

export type ProjectProfile =
  | "laravel-react"
  | "laravel"
  | "wordpress"
  | "node-web"
  | "python"
  | "generic"
  | "gsc";

export type AllowedProgram = "git" | "php" | "npm" | "composer" | "python" | "pytest" | "sail";

export interface ProfileDefinition {
  id: ProjectProfile;
  label: string;
  defaultIgnores: string[];
  sensitiveExact: string[];
  allowedPrograms: AllowedProgram[];
}

export const PROFILES: Record<ProjectProfile, ProfileDefinition> = {
  "laravel-react": {
    id: "laravel-react",
    label: "Laravel + React / Livewire",
    defaultIgnores: [
      "vendor/**",
      "node_modules/**",
      ".git/**",
      "public/build/**",
      "storage/logs/**",
      "storage/framework/cache/**",
      "storage/framework/sessions/**",
      "storage/framework/views/**",
      "bootstrap/cache/**",
    ],
    sensitiveExact: [
      "auth.json",
      ".npmrc",
      "bootstrap/cache/config.php",
      "storage/oauth-private.key",
      "storage/oauth-public.key",
    ],
    allowedPrograms: ["git", "php", "npm", "composer"],
  },
  laravel: {
    id: "laravel",
    label: "Laravel (PHP)",
    defaultIgnores: [
      "vendor/**",
      "node_modules/**",
      ".git/**",
      "public/build/**",
      "storage/logs/**",
      "storage/framework/**",
      "bootstrap/cache/**",
    ],
    sensitiveExact: [
      "auth.json",
      ".npmrc",
      "bootstrap/cache/config.php",
      "storage/oauth-private.key",
      "storage/oauth-public.key",
    ],
    allowedPrograms: ["git", "php", "composer", "npm"],
  },
  wordpress: {
    id: "wordpress",
    label: "WordPress Plugin / Theme",
    defaultIgnores: ["vendor/**", "node_modules/**", ".git/**", "build/**"],
    sensitiveExact: ["wp-config.php", "auth.json", ".npmrc"],
    allowedPrograms: ["git", "php", "composer", "npm"],
  },
  "node-web": {
    id: "node-web",
    label: "Node / React / TypeScript",
    defaultIgnores: ["node_modules/**", ".git/**", "dist/**", "build/**", ".next/**", "coverage/**"],
    sensitiveExact: [".npmrc", ".yarnrc.yml"],
    allowedPrograms: ["git", "npm"],
  },
  python: {
    id: "python",
    label: "Python / PyTorch",
    defaultIgnores: [
      ".git/**",
      ".venv/**",
      "venv/**",
      "__pycache__/**",
      ".pytest_cache/**",
      "*.pyc",
      "dist/**",
      "build/**",
    ],
    sensitiveExact: [".pypirc"],
    allowedPrograms: ["git", "python", "pytest"],
  },
  generic: {
    id: "generic",
    label: "Generic Project",
    defaultIgnores: [".git/**", "node_modules/**", "vendor/**", "dist/**", "build/**"],
    sensitiveExact: [".npmrc", "auth.json"],
    allowedPrograms: ["git"],
  },
  gsc: {
    id: "gsc",
    label: "Google Search Console",
    defaultIgnores: [],
    sensitiveExact: [],
    allowedPrograms: [],
  },
};

export function detectSail(projectRoot: string): boolean {
  const hasSailBin = fs.existsSync(path.join(projectRoot, "vendor", "bin", "sail"));
  const hasCompose =
    fs.existsSync(path.join(projectRoot, "compose.yaml")) ||
    fs.existsSync(path.join(projectRoot, "compose.yml")) ||
    fs.existsSync(path.join(projectRoot, "docker-compose.yml")) ||
    fs.existsSync(path.join(projectRoot, "docker-compose.yaml"));
  return hasSailBin && hasCompose;
}

export function detectProfile(projectRoot: string): ProjectProfile {
  const has = (rel: string) => fs.existsSync(path.join(projectRoot, rel));

  const hasArtisan = has("artisan");
  const hasComposer = has("composer.json");
  const hasPkg = has("package.json");

  if (hasArtisan && hasComposer) {
    if (hasPkg) {
      try {
        const pkg = fs.readFileSync(path.join(projectRoot, "package.json"), "utf8");
        if (pkg.includes('"react"') || pkg.includes('"vite"')) {
          return "laravel-react";
        }
      } catch {
      }
    }
    return "laravel";
  }

  if (has("wp-config.php") || has("wp-content") || (has("readme.txt") && has("composer.json"))) {
    return "wordpress";
  }

  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) {
    return "python";
  }

  if (hasPkg) {
    return "node-web";
  }

  return "generic";
}