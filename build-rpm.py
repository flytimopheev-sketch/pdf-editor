#!/usr/bin/env python3
"""Сборка RPM-пакета «Редактор PDF» для РЕД ОС через системный rpmbuild.

Использование:
  1. bash build-electron.sh   # создаёт dist-electron/pdf-editor-<версия>-x86_64
  2. python3 build-rpm.py     # собирает pdf-editor-<версия>-1.<арх>.rpm

Требует rpmbuild в PATH (в РЕД ОС: dnf install rpm-build).
"""

import os
import shutil
import subprocess
import sys
import tarfile
import json
from pathlib import Path

APP_NAME = "pdf-editor"
# Версия — единый источник истины: package.json
with open(Path(__file__).resolve().parent / "package.json", encoding="utf-8") as _f:
    VERSION = json.load(_f)["version"]
RELEASE = "1"
ARCH = "x86_64"

PROJECT_DIR = Path(__file__).resolve().parent
PACKAGE_DIR = PROJECT_DIR / "dist-electron" / f"{APP_NAME}-{VERSION}-{ARCH}"
TOPDIR = PROJECT_DIR / ".rpm-top"
SPEC = PROJECT_DIR / "rpm" / f"{APP_NAME}.spec"


def main() -> int:
    if not PACKAGE_DIR.is_dir():
        print(f"ОШИБКА: не найден {PACKAGE_DIR}")
        print("Сначала выполните: bash build-electron.sh")
        return 1

    RPMBUILD = shutil.which("rpmbuild")
    RPMTOOL = None
    if RPMBUILD is None:
        # Переносной rpmtool (обёртка над локально извлечённым rpmbuild, без root)
        for candidate in ("/tmp/rpmtool/rpmbuild.sh", "/tmp/rpm-toolchain/root/usr/bin/rpmbuild"):
            if os.path.exists(candidate) and os.access(candidate, os.X_OK):
                RPMBUILD = candidate
                RPMTOOL = "/tmp/rpmtool/root/usr/lib/rpm"
                break
    if RPMBUILD is None:
        print("ОШИБКА: rpmbuild не найден в PATH")
        print("В РЕД ОС: sudo dnf install rpm-build")
        return 1
    print(f"rpmbuild: {RPMBUILD}")

    # Дерево сборки rpmbuild
    for sub in ("BUILD", "RPMS", "SRPMS", "SOURCES", "TMP", "BUILDROOT", "RPMDB"):
        (TOPDIR / sub).mkdir(parents=True, exist_ok=True)

    # Исходный tarball (верхний каталог = pdf-editor-<версия>)
    src_tar = TOPDIR / "SOURCES" / f"{APP_NAME}-{VERSION}.tar.gz"
    print(f"[1/2] Упаковка {src_tar.name} ...")
    with tarfile.open(src_tar, "w:gz") as tar:
        tar.add(PACKAGE_DIR, arcname=f"{APP_NAME}-{VERSION}")

    print("[2/2] Сборка RPM (rpmbuild -bb) ...")
    # Общие --define для системного rpmbuild и переносного rpmtool
    common_defines = [
        "--define", f"_topdir {TOPDIR}",
        "--define", f"_dbpath {TOPDIR}/RPMDB",
        "--define", f"_buildrootdir {TOPDIR}/BUILDROOT",
        "--define", f"buildroot {TOPDIR}/BUILDROOT/%{{NAME}}-%{{VERSION}}-%{{RELEASE}}.%{{_arch}}",
        "--define", f"_tmppath {TOPDIR}/TMP",
        "--define", "_binary_payload w9.gzdio",   # gzip — совместимо с rpm 4.14 (РЕД ОС 8)
        "--define", "__os_install_post %{nil}",   # без strip/brp-скриптов
        "--define", "debug_package %{nil}",
        "--define", "dist .el8",                  # имя пакета: pdf-editor-2.0.0-1.el8.x86_64.rpm
        "--define", f"version {VERSION}",         # версия из package.json
        # Стандартные макросы: при переносном rpmtool (без /usr/lib/rpm/macros)
        # они не подхватываются из системных файлов — задаём явно
        "--define", f"_sourcedir {TOPDIR}/SOURCES",
        "--define", f"_builddir {TOPDIR}/BUILD",
        "--define", f"_srcrpmdir {TOPDIR}/SRPMS",
        "--define", f"_rpmdir {TOPDIR}/RPMS",
        "--define", f"_specdir {TOPDIR}/SPECS",
        "--define", "_prefix /usr",
        "--define", "_sysconfdir /etc",
        "--define", "_datadir /usr/share",
        "--define", "_bindir /usr/bin",
        "--define", "_lib lib",
        "--define", "__mkdir_p /bin/mkdir -p",
        "--define", "__rm /bin/rm",
        "--define", "__cp /bin/cp",
        "--define", "__install /usr/bin/install",
        "--define", "__tar /bin/tar",
        "--define", "__gzip /usr/bin/gzip",
        "--define", "__ln_s /bin/ln -s",
        "--define", "_arch x86_64",
        "--define", "_os linux",
        "--define", "_hostcpu x86_64",
        "--define", "_targetcpu x86_64",
        "--define", "_host x86_64-redhat-linux",
        "--define", "_build x86_64-redhat-linux",
        "--define", "_target x86_64-redhat-linux",
        "--define", "_target_platform x86_64-redhat-linux",
        "--define", "_build_platform x86_64-redhat-linux",
    ]
    if RPMTOOL:
        # Переносной rpmtool: rcfile/macros из локального набора (сборка без root)
        cmd = [RPMBUILD, "-bb",
               "--rcfile", f"{RPMTOOL}/rpmrc",
               "--macros", f"{RPMTOOL}/macros",
               "--define", f"_rpmconfigdir {RPMTOOL}"] + common_defines + [str(SPEC)]
        extra_env = {
            # rpmuncompress и другие хелперы ищут конфиг в /usr/lib/rpm —
            # направляем их в локальный набор
            "RPM_CONFIGDIR": RPMTOOL,
            "LD_LIBRARY_PATH": "/tmp/rpmtool/root/usr/lib/x86_64-linux-gnu"
            + (":" + os.environ["LD_LIBRARY_PATH"] if os.environ.get("LD_LIBRARY_PATH") else ""),
            "PATH": "/tmp/rpmtool/root/usr/bin:" + os.environ.get("PATH", ""),
        }
    else:
        # Системный rpmbuild (РЕД ОС с rpm-build, CI-контейнер AlmaLinux 8)
        cmd = [RPMBUILD, "-bb"] + common_defines + [str(SPEC)]
        extra_env = {}
    result = subprocess.run(
        cmd,
        env={
            **os.environ,
            **extra_env,
        },
    )
    if result.returncode != 0:
        print("ОШИБКА: rpmbuild завершился с ошибкой")
        return result.returncode

    rpms = sorted((TOPDIR / "RPMS" / ARCH).glob(f"{APP_NAME}-{VERSION}-*.rpm"))
    if not rpms:
        print("ОШИБКА: RPM не найден после сборки")
        return 1

    out = PROJECT_DIR / rpms[0].name
    shutil.copy2(rpms[0], out)
    size_mb = out.stat().st_size / 1024 / 1024
    print()
    print("==========================================")
    print("  ✓ RPM собран!")
    print("==========================================")
    print(f"  Файл: {out} ({size_mb:.1f} МБ)")
    print()
    print("Установка на РЕД ОС:")
    print(f"  sudo dnf install ./{out.name}")
    print("  или:  sudo rpm -ivh ./" + out.name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
