"""POSIX worker run in the selected namespace. No shell, recursive rm or process signals."""

import contextlib
import fcntl
from fnmatch import fnmatchcase
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
SOURCES = set(
    "wikidata wiktionary wiktionary-ru wiktionary-render wiktionary-reverse wiktionary-pivot rnc-frequency ruwiki-context ruwiki-frequency http tatoeba".split()
)
UID = os.geteuid()


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def identity(s):
    return [
        s.st_dev,
        s.st_ino,
        s.st_uid,
        s.st_mode,
        s.st_size,
        s.st_ctime_ns,
        s.st_mtime_ns,
        s.st_nlink,
    ]


def mounts():
    if sys.platform == "linux":
        lines = Path("/proc/self/mountinfo").read_text().splitlines()
        return {
            re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4]) for line in lines
        }
    data = subprocess.check_output(["/sbin/mount"], text=True)
    return {line.split(" on ", 1)[1].rsplit(" (", 1)[0] for line in data.splitlines()}


def activity():
    """Keep process generations and paths in memory. Never export arguments or environment."""
    opened, agents, limited = set(), {}, False
    if sys.platform == "linux":
        for proc in Path("/proc").iterdir():
            if not proc.name.isdigit() or int(proc.name) == os.getpid():
                continue
            try:
                if proc.stat().st_uid != UID and UID:
                    continue
                fields = (proc / "stat").read_text().rsplit(")", 1)[1].split()
                if fields[0] == "Z":
                    continue
                generation = fields[19]
                args = (proc / "cmdline").read_bytes().split(b"\0")
                name = (proc / "comm").read_text().strip().lower()
                if any(key in name for key in ("codex", "formal-ai", "updater", "claude")):
                    agents[proc.name] = generation
                    args += (proc / "environ").read_bytes().split(b"\0")
                # DSS's own selectors are not activity evidence.
                for value in ([] if int(proc.name) == os.getppid() else args):
                    value = os.fsdecode(value).split("=", 1)[-1]
                    if value.startswith("/"):
                        opened.add(value)
                for fd in [proc / "cwd", proc / "exe", *list((proc / "fd").iterdir())]:
                    with contextlib.suppress(FileNotFoundError):
                        opened.add(os.readlink(fd))
            except (FileNotFoundError, ProcessLookupError):
                continue
            except (OSError, IndexError, UnicodeError):
                limited = True
    else:
        result = subprocess.run(
            ["/usr/sbin/lsof", "-nP", "-u", str(UID), "-Fpn0"], capture_output=True
        )
        limited = result.returncode != 0 or bool(result.stderr)
        pid = None
        for field in result.stdout.split(b"\0"):
            field = field.lstrip(b"\n")
            if field.startswith(b"p"):
                pid = field[1:]
            if field.startswith(b"n/") and pid != str(os.getpid()).encode():
                opened.add(os.fsdecode(field[1:]))
        lines = subprocess.check_output(
            ["/bin/ps", "-Aww", "-o", "pid=,lstart=,command="], text=True
        )
        for line in lines.splitlines():
            parts = line.split(None, 6)
            if (
                len(parts) == 7
                and int(parts[0]) not in (os.getpid(), os.getppid())
                and re.search(
                    r"(?:^|/)(?:codex|formal-ai|updater|claude)[^/ ]*(?: |$)", parts[6], re.I
                )
            ):
                agents[parts[0]] = " ".join(parts[1:6])
                opened.update(a.split("=", 1)[-1] for a in parts[6].split() if "/" in a)
    busy = set()
    for path in opened:
        if path.startswith("/"):
            busy.add(path)
            busy.update(map(str, Path(path).parents))
    return busy, agents, limited


def regular(path):
    s = path.lstat()
    require(
        stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid == UID and path.resolve() == path,
        "need an owned single-link regular file without symlinks",
    )
    return s


def checksum(path):
    regular(path)
    h = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(262144), b""):
            h.update(block)
    return h.hexdigest()


def installer_alias(path, component):
    return (
        component
        and path == component / "codex"
        and component.parent.name == "releases"
        and path.is_symlink()
        and os.readlink(path) == "bin/codex"
    )


def release(path):
    root = path.parent.parent
    require(path.is_dir(), "not a release directory")
    current = root / "current"
    require(
        current.is_symlink() and current.resolve().parent == path.parent,
        "current release unresolved",
    )
    if path == current.resolve():
        return "current release", "retain active selection"
    history = root / "selection-history"
    regular(history)
    lines = history.read_text().splitlines()
    s = current.lstat()
    stamp = f"{s.st_dev} {s.st_ino} {s.st_ctime_ns // 10**9}.{s.st_ctime_ns % 10**9:09d}"
    require(
        len(lines) == 3
        and lines[0] == current.resolve().name
        and lines[2] == stamp
        and lines[1] not in (".", "..")
        and "/" not in lines[1]
        and current.resolve().is_dir(),
        "missing or stale rollback history",
    )
    if path.name == lines[1]:
        return "rollback release", "retain previous selection"
    require(not os.path.lexists(root / ".migration-current"), "migration in progress")
    require(
        not any(p.is_symlink() and p.resolve() == path for p in root.iterdir()),
        "referenced release",
    )
    mirror = Path.home() / ".codex/packages/app-server-daemon/releases" / path.name
    require(
        mirror != path and mirror.resolve() == mirror and mirror.is_dir(),
        "shared offline release missing",
    )
    manifest = path / "codex-package.json"
    regular(manifest)
    package = json.loads(manifest.read_text())
    version, target, entry = package["version"], package["target"], package["entrypoint"]
    require(
        re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][\w.+-]+)?", version)
        and re.fullmatch(r"[\w.-]+", target)
        and (
            path.name == f"{version}-{target}"
            or re.fullmatch(r"local-[0-9a-f]{64}-" + re.escape(target), path.name)
        )
        and entry in ("bin/codex", "bin/codex.exe"),
        "unknown package name or entrypoint",
    )
    regular(path / entry)
    require(
        not any(p.is_symlink() and not installer_alias(p, mirror) for p in mirror.rglob("*")),
        "linked shared recovery data",
    )
    for p in path.rglob("*"):
        if installer_alias(p, path):
            require(installer_alias(mirror / "codex", mirror), "offline alias differs")
            continue
        require(not p.is_symlink(), "symlink in release")
        if not p.is_dir():
            require(
                checksum(p) == checksum(mirror / p.relative_to(path)),
                "local edits or unavailable offline copy",
            )
    return "obsolete release with identical shared files", None


def plugin(path):
    marker = path.with_suffix(".sha")
    regular(marker)
    revision = marker.read_text().strip()
    require(re.fullmatch("[0-9a-f]{40}", revision), "invalid revision marker")
    config = path / ".git/config"
    regular(config)
    require(
        not re.search(
            r"include|filter|hookspath|fsmonitor|worktree|external|sshcommand",
            config.read_text(),
            re.I,
        ),
        "custom Git configuration requires manual review",
    )

    def git(root, *args):
        result = subprocess.run(
            [
                "git",
                "--no-optional-locks",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
                "-C",
                str(root),
                *args,
            ],
            env={
                "PATH": os.environ["PATH"],
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_CONFIG_GLOBAL": "/dev/null",
                "GIT_NO_LAZY_FETCH": "1",
            },
            capture_output=True,
        )
        require(result.returncode == 0, "missing origin or unavailable Git revision")
        return result.stdout.strip()

    require(git(path, "rev-parse", "HEAD") == revision.encode(), "revision marker mismatch")
    require(
        not git(path, "status", "--porcelain", "--ignored", "--untracked-files=all"),
        "local edits, ignored or untracked data",
    )
    origin = git(path, "remote", "get-url", "origin")
    require(
        origin and not re.search(rb"://[^/]*@", origin), "missing origin or credentials in origin"
    )
    require(
        not git(path, "fsck", "--full", "--no-reflogs", "--unreachable"),
        "unreferenced local Git data",
    )
    mirror = Path.home() / ".codex/.tmp/plugins"
    require(
        mirror != path and mirror.resolve() == mirror and mirror.is_dir(),
        "offline plugin source unavailable",
    )
    regular(mirror / ".git/config")
    require(not git(mirror, "fsck", "--full"), "offline Git objects unavailable")
    require(
        git(mirror, "remote", "get-url", "origin") == origin
        and git(mirror, "rev-parse", "HEAD") == revision.encode(),
        "offline source revision or origin mismatch",
    )
    require(not git(path, "stash", "list"), "local stash")
    require(
        all(
            ref == revision.encode()
            for ref in git(path, "for-each-ref", "--format=%(objectname)").splitlines()
        ),
        "additional local revisions",
    )
    return "clean plugin checkout with matching offline origin and revision", None


def verify_component(path, home, stack):
    plugin_tree = path == home / ".tmp/plugins"
    locks = (
        [home / ".tmp/plugins.sync.lock"]
        if plugin_tree
        else [
            home / "packages/app-server-daemon/install.lock",
            home / "app-server-daemon/daemon.lock",
        ]
    )
    try:
        for lock in locks:
            if lock in stack.held:
                require(identity(lock.lstat()) == stack.held[lock], "lock replaced")
                continue
            require(not os.path.lexists(str(lock) + ".d"), "update lock directory present")
            before = regular(lock)
            handle = stack.enter_context(os.fdopen(os.open(lock, os.O_RDWR | os.O_NOFOLLOW), "r+b"))
            require(
                identity(before) == identity(os.fstat(handle.fileno())), "lock identity changed"
            )
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if sys.platform == "darwin":
                fcntl.lockf(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            stack.held[lock] = identity(before)
        return plugin(path) if plugin_tree else release(path)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        return (
            "plugin" if plugin_tree else "daemon release"
        ), "cannot verify locks or recovery: " + str(error)


@contextlib.contextmanager
def parent_fd(path, parents):
    fd = os.open("/", DIR)
    try:
        for name, expected in zip(path.parts[1:-1], parents):
            child = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
            require(identity(os.fstat(fd))[:4] == expected, "ancestor identity changed")
        yield fd
    finally:
        os.close(fd)


def remove(row):
    path = Path(row["path"])
    with parent_fd(path, row["parents"]) as fd:
        current = os.stat(path.name, dir_fd=fd, follow_symlinks=False)
        if row["kind"] == "installer-alias":
            require(os.readlink(path.name, dir_fd=fd) == "bin/codex", "installer alias changed")
        directory = row["kind"] == "directory"
        end = 4 if directory else 8
        require(identity(current)[:end] == row["identity"][:end], "identity or writer changed")
        (os.rmdir if directory else os.unlink)(path.name, dir_fd=fd)
        require(not os.path.lexists(path), "post-check found a replacement")


def inventory(root):
    """Optional local provider export. A claim alone never qualifies a file."""
    source = root / "inventory.json"
    if not os.path.lexists(source):
        return {}, "legacy storage without provider inventory"
    try:
        regular(source)
        data = json.loads(source.read_text())
        require(
            data["schema"] == "formal-ai/cache/v1" and isinstance(data["entries"], dict),
            "unsupported inventory schema",
        )
        return data["entries"], "formal-ai/cache/v1"
    except (OSError, ValueError, TypeError, KeyError):
        return {}, "unsupported or unreadable inventory schema"


def provider_file(path, root, records):
    record = records.get(str(path.relative_to(root)))
    if not isinstance(record, dict):
        return None, "legacy cache, unverified writer and offline recovery", None
    try:
        last = record["lastUseMs"]
        require(type(last) is int and 0 < last <= time.time() * 1000, "unknown last use")
        recovery = Path(record["offlineCopy"])
        require(
            recovery.is_absolute()
            and root not in recovery.parents
            and record["exclusive"] is True
            and record["pinned"] is False
            and checksum(path) == record["sha256"] == checksum(recovery),
            "pinned, shared, modified or recovery unavailable",
        )
        return last, "verified independent offline copy", None
    except (OSError, KeyError, TypeError, ValueError, RuntimeError):
        return (
            None,
            "unverified provider entry",
            "verify pin, ownership, last use and independent offline copy",
        )


def locked(path, bucket):
    return any(
        os.path.lexists(p)
        for p in [
            bucket.parent / ".lock",
            bucket.parent / (bucket.name + ".lock"),
            bucket / ".lock",
            Path(str(path) + ".lock"),
        ]
    )


def under(path, root):
    return path == root or root in path.parents


class Review:
    def __init__(self, request, stack):
        self.req = request
        self.stack = stack
        self.stack.held = {}
        self.rows = {}
        self.mounts = mounts()
        self.busy, self.agents, self.limited = activity()
        self.components = {}
        self.guard = {}
        self.protected = {}
        self.providers = {}
        self.inventories = {}
        self.matches = set()
        self.roots = {
            Path(p)
            for item in request["items"]
            if item["rule"] == "formal-ai-cache"
            for p in item["paths"]
        }
        self.roots.update(Path(p) for p in request["providerRoots"])
        self.recovery = set()
        self.before = {}
        self.trim = request["trim"]

    def provider(self, path):
        for root in self.roots:
            if under(path, root):
                return root
        for parent in [path, *path.parents]:
            if parent.parent.name == "formal-ai" or str(parent.parent) == os.getenv(
                "FORMAL_AI_CACHE_DIR"
            ):
                return parent
        return None

    def classify(self, path, row, bucket, component):
        home = next((p for p in [path, *path.parents] if p.name == ".codex"), None)
        if bucket and bucket.name == "ephemeral":
            if home and (
                path == home / ".tmp/plugins"
                or path.parent == home / "packages/app-server-daemon/releases"
            ):
                component = path
                category, reason = verify_component(path, home, self.stack)
                if str(home) in self.busy:
                    reason = "isolated home in use by process, updater or open handle"
                if not self.req["runtime"] or not {row["id"], str(path)}.intersection(
                    self.req["include"]
                ):
                    reason = reason or "requires --runtime and exact component selection"
                self.components[path] = (category, reason)
                if not reason:
                    guards = (
                        [home / ".tmp/plugins.sha"]
                        if path.name == "plugins"
                        else [
                            path.parent.parent / "current",
                            path.parent.parent / "selection-history",
                        ]
                    )
                    self.guard[str(path)] = {p: identity(p.lstat()) for p in guards}
            if component:
                row["component"] = str(component)
                row["category"], row["hold"] = self.components[component]
            else:
                row["category"] = "protected isolated home, history or unknown state"
                row["hold"] = "no supported action outside verified runtime components"
        elif bucket:
            root = bucket.parent
            if root not in self.providers:
                self.providers[root] = inventory(root)
                source = root / "inventory.json"
                self.inventories[root] = (
                    identity(source.lstat()) if os.path.lexists(source) else None
                )
            records, schema = self.providers[root]
            row["inventory"] = schema
            if bucket.name not in SOURCES or schema.startswith("unsupported"):
                row["hold"] = "unknown artifact or unsupported schema, no provider action"
            elif path == bucket:
                row["hold"] = "retain cache root"
            elif row["kind"] == "file":
                last, proof, hold = provider_file(path, root, records)
                row.update(lastUseMs=last, category=proof, hold=hold)
                if last:
                    self.recovery.add(records[str(path.relative_to(root))]["offlineCopy"])
                if last is None and not hold:
                    if not re.fullmatch("[0-9a-f]{40}\\.json", path.name) or path.parent != bucket:
                        row["hold"] = "unknown legacy artifact"
                    elif not self.req["legacy"]:
                        row["hold"] = "requires --review-legacy for unverified offline loss"
                if self.req["unused"] is not None and (last is None or last > self.req["unused"]):
                    row["hold"] = "recent or unknown last use"
            if locked(path, bucket):
                row["hold"] = "source or entry lock present"
        elif (
            home
            or any(part in (".claude", "sessions", "history", "credentials") for part in path.parts)
            or path.name in ("auth.json", ".env", "credentials.json")
        ):
            row["hold"] = "protected agent home, history or credentials"
        if self.req["unused"] is not None and not row.get("lastUseMs"):
            row["hold"] = "requires verified last use"
        return component

    def walk(
        self,
        path,
        items,
        parent=None,
        selected=False,
        excluded=False,
        component=None,
        inherited=None,
    ):
        key = str(path)
        if key in self.rows:
            return
        row = dict(
            path=key,
            id=digest(self.req["env"] + "\0" + key)[:24],
            parent=parent,
            kind="unknown",
            category=items[0]["kind"],
            allocated=0,
            logical=0,
            hold=None,
            rules=[item["rule"] for item in items],
        )
        self.rows[key] = row
        tokens = {key, row["id"]}
        for item in items:
            if key in item["paths"]:
                tokens.update([item["id"], "rule:" + item["rule"], "all"])
        self.matches.update(tokens.intersection(self.req["include"]))
        selected = selected or bool(tokens.intersection(self.req["include"]))
        excluded = (
            excluded
            or bool(tokens.intersection(self.req["exclude"]))
            or any(
                fnmatchcase(key if "/" in pattern else path.name, pattern)
                for pattern in self.req["exclude"]
            )
        )
        row.update(requested=selected, excluded=excluded)
        try:
            alias = installer_alias(path, component)
            require(
                path.is_absolute() and path != Path("/") and (alias or path.resolve() == path),
                "symlink or noncanonical path",
            )
            s = path.lstat()
            row["identity"] = identity(s)
            row["kind"] = "directory" if stat.S_ISDIR(s.st_mode) else "file"
            if alias:
                row["kind"] = "installer-alias"
            require(alias or stat.S_ISREG(s.st_mode) or stat.S_ISDIR(s.st_mode), "special file")
            require(
                key not in self.mounts
                and not any(under(path, Path(m)) for m in self.req["mounts"]),
                "mount boundary",
            )
            require(
                not any(str(p) in self.mounts and str(p) != "/" for p in path.parents),
                "mounted storage",
            )
            if s.st_uid != UID or (not stat.S_ISDIR(s.st_mode) and s.st_nlink != 1):
                inherited = "foreign owner or hard link"
            if stat.S_ISDIR(s.st_mode) and s.st_mode & 0o022:
                inherited = "directory writable by others"
            # A generic traversal cannot prove recovery or recheck Python sources.
            if any(
                i["rule"] in ("cached-tool-sources", "temp-node-runtimes", "temp-git-clones")
                or i["rule"].startswith("docker-desktop-update-")
                or (i["rule"] == "python-bytecode" and "__pycache__" in path.parts)
                for i in items
            ):
                inherited = "requires ordinary cleanup with rule-specific safety checks"
            if any(i["consent"] for i in items):
                inherited = "separate consent required: " + ", ".join(
                    i["consent"] for i in items if i["consent"]
                )
            row["parents"] = [identity(p.lstat())[:4] for p in reversed(list(path.parents)[:-1])]
            bucket = self.provider(path)
            component = self.classify(path, row, bucket, component)
            if bucket and bucket.name == "ephemeral" and not component and stat.S_ISREG(s.st_mode):
                self.protected[key] = row["identity"]
            if (
                bucket
                and bucket.name in SOURCES
                and path != bucket
                and row["kind"] == "directory"
                and row.get("inventory", "").startswith("legacy")
            ):
                row["hold"] = "unknown legacy directory"
            if key in self.busy:
                row["hold"] = "open handle or process path"
            if self.limited:
                row["hold"] = "incomplete same-user process visibility"
            row["hold"] = inherited or row["hold"]
            if stat.S_ISDIR(s.st_mode):
                names = sorted(os.listdir(path))
                pages = {}
                compact = (
                    len(names) > 1024
                    and bucket == path
                    and path.name in SOURCES
                    and row.get("inventory", "").startswith("legacy")
                )
                for name in names:
                    child = path / name
                    linked = self.by_path.get(str(child), [])
                    self.walk(
                        child, items + linked, row["id"], selected, excluded, component, inherited
                    )
                    sub = self.rows[str(child)]
                    row["logical"] += sub["logical"]
                    row["allocated"] += sub["allocated"]
                    if (
                        compact
                        and not linked
                        and sub["kind"] == "file"
                        and sub["category"].startswith("legacy cache")
                        and not sub["excluded"]
                        and re.fullmatch(r"[0-9a-f]{40}\.json", name)
                        and sub["hold"]
                        in (
                            None,
                            "requires --review-legacy for unverified offline loss",
                            "requires verified last use",
                        )
                        and sub["id"] not in self.matches
                        and str(child) not in self.matches
                    ):
                        # Store the common fields once per prefix for very large legacy datasets.
                        self.page(pages, row, sub, name)
                        del self.rows[str(child)]
                for page in pages.values():
                    page["members"] = "\n".join(page["members"])
                    self.rows[page["id"]] = page
            else:
                row["allocated"] = s.st_blocks * 512
                row["logical"] = s.st_size
            if selected and s.st_dev not in self.before:
                self.before[s.st_dev] = (path.parent, free(path.parent))
        except (OSError, RuntimeError, ValueError) as error:
            row["hold"] = str(error)

    def page(self, pages, parent, child, name):
        selected = child["requested"]
        prefix = name[:2]
        page_id = digest(parent["id"] + prefix)[:24]
        if page_id in self.req["include"]:
            self.matches.add(page_id)
            selected = True
        excluded = page_id in self.req["exclude"]
        over = self.trim is not None and self.trim <= 0
        if selected and not excluded and not over and self.trim is not None and not child["hold"]:
            self.trim -= child["allocated"]
        page = pages.setdefault(
            (prefix, over),
            dict(
                id=page_id + ("-retained" if over else ""),
                path=parent["path"],
                parent=parent["id"],
                kind="legacy-files",
                rules=parent["rules"],
                category=child["category"],
                hold="trim target reached" if over else child["hold"],
                requested=selected,
                excluded=excluded,
                logical=0,
                allocated=0,
                count=0,
                members=[],
                prefix=prefix,
            ),
        )
        page["logical"] += child["logical"]
        page["allocated"] += child["allocated"]
        page["count"] += 1
        page["members"].append(
            f"{name} {child['id']} {child['logical']} {child['allocated']} {proof(child)}"
        )

    def plan(self):
        self.by_path = {}
        for item in self.req["items"]:
            for path in item["paths"]:
                self.by_path.setdefault(path, []).append(item)
        for path in sorted(self.by_path, key=len):
            self.walk(Path(path), self.by_path[path])
        for copy in self.recovery:
            if copy in self.rows:
                self.rows[copy]["hold"] = "offline recovery copy"
        for component in self.components:
            group = [r for r in self.rows.values() if under(Path(r["path"]), component)]
            if any(r["hold"] or r["excluded"] or not r["requested"] for r in group):
                for r in group:
                    r["hold"] = (
                        r["hold"] or "component must be complete, verified and selected as a unit"
                    )
        remaining = self.trim
        retained = set()
        for row in reversed(self.rows.values()):
            if row["id"] in retained and not row["hold"]:
                row["hold"] = "retained or excluded descendant"
            if row["hold"] or row["excluded"] or not row["requested"]:
                retained.add(row["parent"])
        for row in sorted(self.rows.values(), key=lambda r: r.get("lastUseMs") or float("inf")):
            status = "unselected"
            if row["excluded"]:
                status = "excluded"
            elif row["requested"]:
                status = "skipped" if row["hold"] else "planned"
                if status == "planned" and remaining is not None and row["kind"] != "legacy-files":
                    if remaining <= 0 or row["kind"] != "file" or row.get("component"):
                        status = "skipped"
                        row["hold"] = "trim target reached or not an individual data file"
                    else:
                        remaining -= row["allocated"]
            row["status"] = status
            row["action"] = (
                "retain"
                if row["hold"] or row["excluded"]
                else ("rmdir if empty" if row["kind"] == "directory" else "unlink")
            )
            if row["kind"] == "directory" and "parents" in row:
                row["directoryIdentity"] = digest(str((row["identity"][:4], row["parents"])))
            row["proof"] = digest(row["members"]) if "members" in row else proof(row)
            row.pop("identity", None)
            row.pop("parents", None)
        return self.rows

    def apply(self):
        previous = self.req["approved"]
        changed = set()
        for path, row in self.rows.items():
            if row.get("component") and previous.get(path) != row["proof"]:
                changed.add(row["component"])
        for key in previous:
            if key not in self.rows:
                self.rows[key] = dict(
                    path=key, status="skipped", hold="no longer discovered", requested=True
                )
                changed.update(str(c) for c in self.components if under(Path(key), c))
        for key, row in reversed(self.rows.items()):
            if row["status"] != "planned":
                if key in previous and row["status"] != "excluded":
                    row["status"] = "failed"
                    row["hold"] = row.get("hold") or "no longer eligible"
                continue
            try:
                require(
                    previous.get(key) == row["proof"] and row.get("component") not in changed,
                    "not in reviewed plan or identity changed",
                )
                if "members" in row:
                    self.apply_page(row)
                else:
                    self.apply_one(key, row)
                row["status"] = "removed"
            except (ValueError, OSError, RuntimeError) as error:
                if row.get("component"):
                    changed.add(row["component"])
                row.update(status="failed", hold=str(error))
            row.pop("parents", None)
            row.pop("identity", None)

    def apply_page(self, row):
        row["removedCount"] = row["removedBytes"] = 0
        row["errors"] = []
        for line in row["members"].splitlines():
            name, _, _, size, expected = line.split()
            key = str(Path(row["path"]) / name)
            try:
                self.apply_one(
                    key, dict(path=key, kind="file", category=row["category"], proof=expected)
                )
                row["removedCount"] += 1
                row["removedBytes"] += int(size)
            except (ValueError, OSError, RuntimeError) as error:
                row["errors"].append(dict(path=key, reason=str(error)))
        require(not row["errors"], "one or more files failed checks")

    def apply_one(self, key, row):
        path = Path(key)
        row["identity"] = identity(path.lstat())
        row["parents"] = [identity(p.lstat())[:4] for p in reversed(list(path.parents)[:-1])]
        require(
            proof(row) == row["proof"]
            or row["kind"] == "directory"
            and row["directoryIdentity"] == digest(str((row["identity"][:4], row["parents"]))),
            "path changed",
        )
        if (
            time.monotonic() >= self.refresh
            or row.get("component")
            and self.active_component != row["component"]
        ):
            self.busy, current, self.limited = activity()
            self.mounts = mounts()
            self.refresh = time.monotonic() + 0.1
            self.current = current
            self.active_component = row.get("component")
        if row.get("component"):
            home = next(p for p in path.parents if p.name == ".codex")
            for guard, expected in {**self.stack.held, **self.guard[row["component"]]}.items():
                require(
                    identity(guard.lstat()) == expected and not os.path.lexists(str(guard) + ".d"),
                    "runtime lock or selection changed",
                )
            require(
                str(home) not in self.busy and self.current == self.agents,
                "agent generation or home activity changed",
            )
        require(not self.limited and key not in self.busy, "new writer or incomplete visibility")
        require(
            not any(str(p) in self.mounts for p in [path, *path.parents] if str(p) != "/"),
            "mount boundary",
        )
        bucket = self.provider(path)
        if bucket and bucket.name in SOURCES:
            require(not locked(path, bucket), "source lock appeared")
            source = bucket.parent / "inventory.json"
            require(
                (identity(source.lstat()) if os.path.lexists(source) else None)
                == self.inventories[bucket.parent],
                "provider inventory changed",
            )
            if row.get("lastUseMs"):
                records, _ = self.providers[bucket.parent]
                require(
                    provider_file(path, bucket.parent, records)[0] == row["lastUseMs"],
                    "offline recovery changed",
                )
        remove(row)


def proof(row):
    return digest(
        str((row.get("identity"), row.get("parents"), row["category"], row.get("lastUseMs")))
    )


def free(path):
    v = os.statvfs(path)
    return v.f_bavail * v.f_frsize


def run(request):
    with contextlib.ExitStack() as stack:
        review = Review(request, stack)
        rows = review.plan()
        checks = {}
        if request.get("approved") is not None:
            review.refresh = 0
            review.apply()
            busy, agents, limited = activity()
            checks["servicesUnchanged"] = agents == review.agents
            checks["visibilityLimited"] = limited
            checks["protectedChanged"] = [
                key
                for key, value in review.protected.items()
                if not os.path.lexists(key) or identity(os.lstat(key)) != value
            ]
            checks["protectedChecked"] = len(review.protected)
            checks["remaining"] = [
                r["path"]
                for r in rows.values()
                if r["status"] == "removed" and "members" not in r and os.path.lexists(r["path"])
            ]
            for r in rows.values():
                if r["status"] == "removed" and "members" in r:
                    surviving = set(os.listdir(r["path"]))
                    checks["remaining"].extend(
                        str(Path(r["path"]) / line.split()[0])
                        for line in r["members"].splitlines()
                        if line.split()[0] in surviving
                    )
            checks["freeDelta"] = {
                str(dev): free(path) - before
                for dev, (path, before) in review.before.items()
                if path.exists()
            }
        return dict(
            rows=list(rows.values()),
            matches=sorted(review.matches),
            checks=checks,
            limited=review.limited,
        )


print(json.dumps(run(json.load(sys.stdin)), separators=(",", ":")))
