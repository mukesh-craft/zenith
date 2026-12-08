import os, shutil, sys, fnmatch

src, dest, pydir = sys.argv[1], sys.argv[2], sys.argv[3]
print('stage_copy start', flush=True)
ANY_SKIP = {".git", "node_modules", "apps", "website", "tests", "__pycache__", ".venv", ".hermes", "contributors", "plugin-catalog", "optional-skills", "ui-tui", "assets", "Dockerfile", "flake.nix", "flake.lock", "justfile", "lefthook.yml", "eslint.config.shared.mjs", "setup-hermes.sh", "setup-hermes.ps1", "pnpm-lock.yaml", "pnpm-workspace.yaml", "AGENTS.md", "cli-config.yaml.example", "ruff.toml"}
ANY_GLOBS = ["README*.md", "CONTRIBUTING*.md", "SECURITY*.md", "*.egg-info", "docker-compose*"]
TOP_SKIP = {"scripts", "web", "optional-mcps", "docker", "nix", "evals", "tests-js", "setup.py"}

def ignore(dirpath, names):
    rel = os.path.relpath(dirpath, src)
    out = []
    for n in names:
        if n in ANY_SKIP or any(fnmatch.fnmatch(n, pat) for pat in ANY_GLOBS):
            out.append(n)
        elif rel == "." and n in TOP_SKIP:
            out.append(n)
    return out

def _copy2(s, d):
    try:
        shutil.copy2(s, d)
    except Exception as e:
        print('SKIP-COPY', s, repr(e), flush=True)

try:
    shutil.copytree(src, dest, ignore=ignore, symlinks=True, dirs_exist_ok=True, ignore_dangling_symlinks=True)
    print('copy main done', flush=True)
    shutil.copytree(os.path.join(src, '.venv'), os.path.join(dest, '.venv'), symlinks=True, dirs_exist_ok=True, ignore_dangling_symlinks=True)
    print('copy venv done', flush=True)
    shutil.copytree(pydir, os.path.join(dest, 'python'), symlinks=True, dirs_exist_ok=True, ignore_dangling_symlinks=True, copy_function=_copy2)
    print('copy python done', flush=True)
except Exception as e:
    print('STAGE-COPY-FAILED:', repr(e), flush=True)
    raise
