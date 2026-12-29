import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const help = `SendP desktop packaging

npm run package:mac -- [--arch arm64|x64|universal] [--version 0.1.0]
npm run package:windows -- [--arch x64|arm64] [--version 0.1.0]
npm run package:all -- [--version 0.1.0]

macOS packages require macOS. Windows builds on macOS/Linux require cargo-xwin,
the Windows Rust target, LLVM, LLD and NSIS. Native Windows builds require MSVC.
Outputs are copied to artifacts/releases/<version>/<platform>-<architecture>.
--dry-run prints the build commands without running them.
`;

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `Build command failed (${result.status ?? result.signal}): ${command}`,
    );
}

function main() {
  const options = {};
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--help") return console.log(help);
    if (flag === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (
      !["--platform", "--arch", "--version"].includes(flag) ||
      !args[i + 1] ||
      args[i + 1].startsWith("--")
    ) {
      throw new Error(`Invalid argument: ${flag}\n${help}`);
    }
    options[flag.slice(2)] = args[++i];
  }
  const host = process.platform;
  const selected =
    options.platform ??
    (host === "darwin" ? "macos" : host === "win32" ? "windows" : "");
  if (!["macos", "windows", "all"].includes(selected))
    throw new Error("Choose --platform macos or windows.");
  if ((selected === "macos" || selected === "all") && host !== "darwin")
    throw new Error(
      "Build macOS packages on macOS. Use --platform windows on this host.",
    );
  if (selected === "all" && options.arch)
    throw new Error("Use separate platform commands to choose architectures.");
  const config = JSON.parse(
    readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"),
  );
  const version = options.version ?? config.version;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version))
    throw new Error(
      "Version must use major.minor.patch, optionally followed by a prerelease label.",
    );
  const platforms = selected === "all" ? ["macos", "windows"] : [selected];
  for (const platform of platforms) {
    const arch =
      options.arch ??
      (platform === "macos"
        ? process.arch === "arm64"
          ? "arm64"
          : "x64"
        : "x64");
    if (
      !(
        platform === "macos" ? ["arm64", "x64", "universal"] : ["x64", "arm64"]
      ).includes(arch)
    )
      throw new Error(`Unsupported architecture for ${platform}: ${arch}`);
    const target =
      platform === "macos"
        ? {
            arm64: "aarch64-apple-darwin",
            x64: "x86_64-apple-darwin",
            universal: "universal-apple-darwin",
          }[arch]
        : `${arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`;
    const native =
      platform === "macos"
        ? host === "darwin" &&
          arch === (process.arch === "arm64" ? "arm64" : "x64")
        : host === "win32" &&
          arch === (process.arch === "arm64" ? "arm64" : "x64");
    const crossWindows = platform === "windows" && host !== "win32";
    const buildConfig = { version };
    if (
      platform === "macos" &&
      !process.env.APPLE_SIGNING_IDENTITY &&
      !config.bundle?.macOS?.signingIdentity
    ) {
      buildConfig.bundle = { macOS: { signingIdentity: "-" } };
    }
    const tauriArgs = [
      "build",
      "--bundles",
      platform === "macos" ? "app,dmg" : "nsis",
      "--config",
      JSON.stringify(buildConfig),
    ];
    if (!native) tauriArgs.push("--target", target);
    if (crossWindows) tauriArgs.push("--runner", "cargo-xwin");
    console.log(`Building SendP ${version} for ${platform} ${arch}`);
    const cli = path.join(root, "node_modules/@tauri-apps/cli/tauri.js");
    if (options.dryRun) {
      console.log(JSON.stringify([process.execPath, cli, ...tauriArgs]));
      continue;
    }
    const env = { ...process.env };
    const localKey = path.join(root, ".local-signing/sendp.key");
    if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(localKey))
      env.TAURI_SIGNING_PRIVATE_KEY = localKey;
    const tools =
      env.SENDP_WINDOWS_TOOLS ?? path.join(root, ".tooling/windows");
    if (crossWindows && existsSync(path.join(tools, "cargo/bin/rustup"))) {
      const bins = [
        path.join(tools, "cargo/bin"),
        path.join(tools, "xwin/bin"),
      ];
      for (const formula of ["llvm", "lld"]) {
        const prefix = spawnSync("brew", ["--prefix", formula], {
          encoding: "utf8",
        });
        if (prefix.status === 0)
          bins.push(path.join(prefix.stdout.trim(), "bin"));
      }
      env.PATH = [...bins, env.PATH ?? ""].join(path.delimiter);
      env.RUSTUP_HOME ??= path.join(tools, "rustup");
      env.XWIN_CACHE_DIR ??= path.join(tools, "sdk");
      env.CARGO_TARGET_DIR ??= path.join(tools, "target");
    }
    run(process.execPath, [cli, ...tauriArgs], env);
    const targetRoot = path.resolve(
      root,
      env.CARGO_TARGET_DIR ?? "src-tauri/target",
    );
    const release = path.join(
      targetRoot,
      ...(native ? [] : [target]),
      "release",
    );
    const output = path.join(
      root,
      "artifacts/releases",
      version,
      `${platform}-${arch}`,
    );
    mkdirSync(output, { recursive: true });
    const files = [];
    const copy = (source, name) => {
      cpSync(source, path.join(output, name), { recursive: true });
      files.push(name);
    };
    const bundle = path.join(
      release,
      "bundle",
      platform === "macos" ? "dmg" : "nsis",
    );
    const extension = platform === "macos" ? ".dmg" : ".exe";
    const installers = existsSync(bundle)
      ? readdirSync(bundle).filter((name) => name.endsWith(extension))
      : [];
    const expectedInstaller =
      platform === "macos"
        ? `${config.productName}_${version}_${arch === "arm64" ? "aarch64" : arch}.dmg`
        : `${config.productName}_${version}_${arch}-setup.exe`;
    if (!installers.includes(expectedInstaller))
      throw new Error(
        `Expected installer was not generated: ${path.join(bundle, expectedInstaller)}`,
      );
    copy(path.join(bundle, expectedInstaller), expectedInstaller);
    if (platform === "windows")
      copy(path.join(release, "sendp.exe"), `SendP_${version}_${arch}.exe`);
    if (platform === "macos") {
      const zip = `SendP_${version}_${arch}.app.zip`;
      run("ditto", [
        "-c",
        "-k",
        "--sequesterRsrc",
        "--keepParent",
        path.join(release, "bundle/macos", `${config.productName}.app`),
        path.join(output, zip),
      ]);
      files.push(zip);
    }
    const checksums =
      files
        .map(
          (name) =>
            `${createHash("sha256")
              .update(readFileSync(path.join(output, name)))
              .digest("hex")}  ${name}`,
        )
        .join("\n") + "\n";
    writeFileSync(path.join(output, "SHA256SUMS.txt"), checksums);
    writeFileSync(
      path.join(output, "build-info.json"),
      JSON.stringify(
        {
          product: config.productName,
          version,
          platform,
          arch,
          target,
          builtAt: new Date().toISOString(),
          files,
        },
        null,
        2,
      ) + "\n",
    );
    console.log(`Packages saved to ${output}`);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
