"""Select the verified OpenSSL maintenance snapshot in the pinned Alpine recipe."""

import re
from pathlib import Path


def replace_recipe_field(recipe: str, pattern: str, value: str) -> str:
    updated, count = re.subn(
        pattern, lambda _: value, recipe, flags=re.MULTILINE | re.DOTALL
    )
    if count != 1:
        raise SystemExit(f"Unexpected Alpine OpenSSL recipe field: {pattern}")
    return updated


def main() -> None:
    snapshot = "openssl-563be06b621a23409ec96a53c92ac3b65096817c"
    upstream = Path("APKBUILD.upstream").read_text()
    recipe = replace_recipe_field(
        upstream,
        r"^pkgver=3\.5\.9\n_abiver=.*?\npkgrel=1$",
        "pkgver=3.5.10_pre20261130\n_abiver=3\npkgrel=0",
    )
    # The upstream snapshot already contains the OpenSSL fixes in the distro's patch list.
    recipe = replace_recipe_field(
        recipe,
        r'^source=".*?"\nbuilddir=[^\n]+$',
        f'source="{snapshot}.tar.gz auxv.patch"\nbuilddir="$srcdir/{snapshot}"',
    )
    recipe = replace_recipe_field(
        recipe,
        r'^sha512sums=".*?"$',
        'sha512sums="\n'
        f"34288462f50c50f624bfb7820f7307f6fcb33805692dc242320f6824a9e44a6d2ef515e01bd2a6f067c6eae96000bd4075db4b5b4ffeb8d51354007b93997ed1  {snapshot}.tar.gz\n"
        'b2541075148fd5af4552d34158deb1a325f5adced90626dc03fd126f47323cde949b15b2657523c34b26530b322312a43bd42ada7295b4f2dd1d3b5d11892c62  auxv.patch\n"',
    )
    # abuild validates pkg-config versions as Alpine versions. Retain the
    # upstream prerelease in the compiled code and use Alpine syntax in metadata.
    install = '\tmake DESTDIR="$pkgdir" install'
    recipe = replace_recipe_field(
        recipe,
        r'^\tmake DESTDIR="\$pkgdir" install$',
        install
        + "\n\t"
        + r"""sed -i 's|^Version: 3\.5\.10-dev$|Version: '"$pkgver"'|' "$pkgdir"/usr/lib/pkgconfig/*.pc""",
    )
    Path("APKBUILD").write_text(recipe)


if __name__ == "__main__":
    main()
