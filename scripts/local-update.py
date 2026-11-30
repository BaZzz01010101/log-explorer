"""Build a new local version and stage it for release/win-unpacked.

    python scripts/local-update.py release          bump, build, package and stage
    python scripts/local-update.py stage VERSION    stage release/VERSION again
    python scripts/local-update.py repair           restore a missing win-unpacked

Staging copies the build to `win-unpacked-next` and describes it in
`local-update.json`. Nothing keeps running: the app shows its Update button
for as long as the staged build is there, also after a restart, and installs
it when the user chooses Update (see src/main/local-update.ts). When the app
is not running, staging installs the build at once. Requires psutil.
"""
from datetime import datetime, timezone
from pathlib import Path
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import uuid

import psutil

ROOT = Path(__file__).resolve().parents[1]
EXECUTABLE = 'AWS Log Explorer.exe'
CHECKED = (EXECUTABLE, 'resources/app.asar')
# Files of the earlier helper-based update.
LEGACY = ('local-update-restart.json',)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def log(message):
    print(datetime.now(timezone.utc).isoformat(timespec='seconds'), message, flush=True)


def backups(release):
    return sorted(release.glob('previous-standard-*/win-unpacked'))


def repair(release):
    """Restores win-unpacked when an install stopped between its two renames."""
    target = release / 'win-unpacked'
    if target.exists():
        return
    saved = backups(release)
    if not saved:
        raise SystemExit(f'{target} is missing and there is no backup')
    saved[-1].rename(target)
    saved[-1].parent.rmdir()
    log(f'restored {target} from {saved[-1].parent.name}')


def running(target):
    expected = Path(target / EXECUTABLE).resolve()
    for process in psutil.process_iter(['name']):
        if (process.info['name'] or '').lower() != EXECUTABLE.lower():
            continue
        try:
            if Path(process.exe()).resolve() == expected:
                return True
        except (psutil.NoSuchProcess, psutil.ZombieProcess):
            pass
        except psutil.AccessDenied:
            return True  # Cannot tell: leave it to the app.
    return False


def install(release, version):
    """Swaps the staged build in, as the app's installer does."""
    target, staged = release / 'win-unpacked', release / 'win-unpacked-next'
    manifest = json.loads((release / 'local-update.json').read_text(encoding='utf-8'))
    backup = release / ('previous-standard-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    backup.mkdir()
    try:
        target.rename(backup / 'win-unpacked')
    except PermissionError:
        backup.rmdir()
        log('the app folder is in use: the app offers the update instead')
        return
    try:
        staged.rename(target)
        for name, value in manifest['files'].items():
            if digest(target / name) != value:
                raise RuntimeError(f'{name} does not match the staged build')
    except BaseException:
        if target.exists():
            target.rename(staged)
        (backup / 'win-unpacked').rename(target)
        backup.rmdir()
        raise
    (release / 'local-update.json').unlink()
    log(f'installed {version}, previous version kept in {backup}')


def stage(release, version):
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise SystemExit(f'Invalid version: {version}')
    release = release.resolve()
    repair(release)
    source = release / version / 'win-unpacked'
    for name in CHECKED:
        if not (source / name).is_file():
            raise SystemExit(f'Missing {source / name}')
    files = {name: digest(source / name) for name in CHECKED}
    pending = release / 'local-update.json'
    staged = release / 'win-unpacked-next'
    # The app stops offering an older staged build before it is replaced.
    pending.unlink(missing_ok=True)
    for name in LEGACY:
        (release / name).unlink(missing_ok=True)
    shutil.rmtree(staged, ignore_errors=True)
    copy = release / f'win-unpacked-next-{uuid.uuid4().hex[:8]}'
    try:
        shutil.copytree(source, copy)
        for name, value in files.items():
            if digest(copy / name) != value:
                raise RuntimeError(f'{name} was not copied correctly')
        copy.rename(staged)
    finally:
        shutil.rmtree(copy, ignore_errors=True)
    temporary = pending.with_name(f'{pending.name}.{uuid.uuid4().hex}')
    temporary.write_text(json.dumps({'version': version, 'files': files}, indent=2) + '\n', encoding='utf-8')
    temporary.replace(pending)
    log(f'staged {version}')
    if running(release / 'win-unpacked'):
        log('the app is running: it offers the update')
    else:
        install(release, version)


def build_release(release):
    def run(command):
        print(f'> {command}', flush=True)
        subprocess.run(command, cwd=ROOT, shell=True, check=True)

    run('npm version patch --no-git-tag-version')
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
    run('npm run build')
    # A directory of its own: the running app lives in release/win-unpacked.
    run(f'npx electron-builder --win --config.directories.output=release/{version}')
    stage(release, version)
    # Desktop tests need out/ built in verification mode.
    run('npx electron-vite build --mode verification')


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('command', choices=['release', 'stage', 'repair'])
    parser.add_argument('version', nargs='?')
    parser.add_argument('--release', type=Path, default=ROOT / 'release')
    arguments = parser.parse_args()
    if arguments.command == 'release':
        build_release(arguments.release)
    elif arguments.command == 'repair':
        repair(arguments.release.resolve())
    elif not arguments.version:
        parser.error('a version is required')
    else:
        stage(arguments.release, arguments.version)


if __name__ == '__main__':
    main()
