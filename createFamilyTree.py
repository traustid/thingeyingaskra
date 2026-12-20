from __future__ import annotations

import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

API_BASE = "https://thingeyingaskra.eggald.in/api"


def load_persons_from_dir(json_dir: str = "json") -> list[dict[str, Any]]:
    files = sorted(os.listdir(json_dir))
    persons: list[dict[str, Any]] = []
    for filename in files:
        if not filename.endswith(".json"):
            continue
        path = os.path.join(json_dir, filename)
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, list):
            persons.extend(data)
    return persons


def extract_id(obj: Any) -> str | None:
    if not isinstance(obj, dict):
        return None
    for container in (obj, obj.get("person") if isinstance(obj.get("person"), dict) else {}):
        raw = container.get("_id") or container.get("id")
        if isinstance(raw, dict) and "$oid" in raw:
            raw = raw["$oid"]
        if raw is not None:
            val = str(raw).strip()
            if val:
                return val
    return None


def extract_label(obj: dict[str, Any], fallback_id: str) -> str:
    person = obj.get("person")
    if isinstance(person, dict):
        if person.get("name"):
            return str(person["name"]).strip()
        names = person.get("names")
        if isinstance(names, list) and names:
            return " ".join(str(n).strip() for n in names if str(n).strip())
    if obj.get("name"):
        return str(obj["name"]).strip()
    names = obj.get("names")
    if isinstance(names, list) and names:
        return " ".join(str(n).strip() for n in names if str(n).strip())
    return fallback_id


def extract_birth_year(obj: dict[str, Any]) -> int | None:
    person = obj.get("person") if isinstance(obj.get("person"), dict) else obj
    birth = person.get("birth") if isinstance(person, dict) else None
    if not isinstance(birth, dict):
        return None

    date_str = str(birth.get("date") or "")
    m = re.match(r"^(-?\d{3,4})", date_str)
    if m:
        return int(m.group(1))

    orig = str(birth.get("original_string") or "")
    m = re.search(r"\b(\d{4})\b", orig)
    return int(m.group(1)) if m else None


class ApiFamilyTreeBuilder:
    def __init__(
        self,
        records: list[dict[str, Any]],
        api_base: str = API_BASE,
        concurrency: int = 16,
        timeout: float = 20.0,
        max_retries: int = 3,
        log_failures: bool = True,
    ) -> None:
        self.api_base = api_base.rstrip("/")
        self.concurrency = concurrency
        self.timeout = timeout
        self.max_retries = max_retries
        self.log_failures = log_failures

        self.by_id: dict[str, dict[str, Any]] = {}
        for rec in records:
            rid = extract_id(rec)
            if rid:
                self.by_id[rid] = rec

        self._rel_cache: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self._failed_keys: set[tuple[str, str]] = set()
        self._inflight: dict[tuple[str, str], asyncio.Task[list[dict[str, Any]]]] = {}
        self._semaphore = asyncio.Semaphore(concurrency)

    async def _fetch_relation(
        self,
        client: httpx.AsyncClient,
        relation: str,
        person_id: str,
    ) -> list[dict[str, Any]]:
        key = (relation, person_id)
        if key in self._rel_cache:
            return self._rel_cache[key]

        existing_task = self._inflight.get(key)
        if existing_task is not None:
            return await existing_task

        async def _run() -> list[dict[str, Any]]:
            encoded_id = quote(person_id, safe="")
            url = f"{self.api_base}/{relation}/{encoded_id}"
            payload: Any = None
            last_error: str | None = None

            for attempt in range(self.max_retries):
                try:
                    async with self._semaphore:
                        resp = await client.get(url)
                    if resp.status_code == 404:
                        # Genuine missing relation endpoint/record; cache empty list
                        self._rel_cache[key] = []
                        return []
                    resp.raise_for_status()
                    payload = resp.json()
                    last_error = None
                    break
                except (httpx.HTTPError, ValueError) as exc:
                    last_error = f"{type(exc).__name__}: {exc}"
                    if attempt < self.max_retries - 1:
                        await asyncio.sleep(0.25 * (2**attempt))

            if last_error is not None:
                self._failed_keys.add(key)
                if self.log_failures:
                    print(f"[WARN] Failed {url} -> {last_error}")
                return []

            if isinstance(payload, dict):
                items = payload.get("result")
                if items is None and isinstance(payload.get("results"), list):
                    items = payload["results"]
            elif isinstance(payload, list):
                items = payload
            else:
                items = []

            if not isinstance(items, list):
                items = []

            cleaned = [item for item in items if isinstance(item, dict)]
            for item in cleaned:
                iid = extract_id(item)
                if iid and iid not in self.by_id:
                    self.by_id[iid] = item

            # Only cache successful responses so transient errors are never poisoned
            self._rel_cache[key] = cleaned
            return cleaned

        task = asyncio.create_task(_run())
        self._inflight[key] = task
        try:
            return await task
        finally:
            self._inflight.pop(key, None)

    async def get_parents(self, client: httpx.AsyncClient, person_id: str) -> list[str]:
        items = await self._fetch_relation(client, "parents", person_id)
        return self._unique_ids(items, exclude={person_id})

    async def get_children(self, client: httpx.AsyncClient, person_id: str) -> list[str]:
        items = await self._fetch_relation(client, "children", person_id)
        return self._unique_ids(items, exclude={person_id})

    async def get_spouses(self, client: httpx.AsyncClient, person_id: str) -> list[str]:
        items = await self._fetch_relation(client, "spouse", person_id)
        return self._unique_ids(items, exclude={person_id})

    @staticmethod
    def _unique_ids(items: list[dict[str, Any]], exclude: set[str]) -> list[str]:
        seen = set(exclude)
        out: list[str] = []
        for item in items:
            iid = extract_id(item)
            if iid and iid not in seen:
                seen.add(iid)
                out.append(iid)
        return out

    async def build_tree_graph(self, client: httpx.AsyncClient, root_id: str) -> dict[str, Any]:
        nodes: dict[str, dict[str, Any]] = {}
        links: list[dict[str, Any]] = []
        link_keys: set[tuple[str, str, str]] = set()

        def add_node(rid: str, generation: int, relation: str) -> None:
            record = self.by_id.get(rid, {"_id": rid})
            if rid not in nodes:
                nodes[rid] = {
                    "id": rid,
                    "label": extract_label(record, rid),
                    "generation": generation,
                    "relation": relation,
                    "birth_year": extract_birth_year(record),
                }
            elif abs(generation) < abs(nodes[rid]["generation"]):
                nodes[rid]["generation"] = generation

        def add_link(source: str, target: str, rel_type: str) -> None:
            if source == target:
                return
            key = (source, target, rel_type)
            if key not in link_keys:
                link_keys.add(key)
                links.append({"source": source, "target": target, "type": rel_type})

        # 0: self + spouses
        add_node(root_id, 0, "self")
        root_spouses = await self.get_spouses(client, root_id)
        for sp_id in root_spouses:
            add_node(sp_id, 0, "spouse")
            add_link(root_id, sp_id, "spouse_of")

        # -1: parents
        parent_ids = await self.get_parents(client, root_id)
        for pid in parent_ids:
            add_node(pid, -1, "parent")
            add_link(pid, root_id, "parent_of")

        # 0: siblings (children of parents, excluding root)
        if parent_ids:
            parent_children_lists = await asyncio.gather(
                *(self.get_children(client, pid) for pid in parent_ids)
            )
            for pid, ch_ids in zip(parent_ids, parent_children_lists):
                for sid in ch_ids:
                    if sid != root_id:
                        add_node(sid, 0, "sibling")
                        add_link(pid, sid, "parent_of")

        # -2: grandparents
        grandparent_ids: list[str] = []
        if parent_ids:
            grandparent_lists = await asyncio.gather(
                *(self.get_parents(client, pid) for pid in parent_ids)
            )
            seen_gp: set[str] = set()
            for pid, gp_ids in zip(parent_ids, grandparent_lists):
                for gpid in gp_ids:
                    add_node(gpid, -2, "grandparent")
                    add_link(gpid, pid, "parent_of")
                    if gpid not in seen_gp:
                        seen_gp.add(gpid)
                        grandparent_ids.append(gpid)

        # -3: great-grandparents & -2: grandparent siblings
        if grandparent_ids:
            ggp_lists = await asyncio.gather(
                *(self.get_parents(client, gpid) for gpid in grandparent_ids)
            )
            ggp_ids: list[str] = []
            seen_ggp: set[str] = set()
            for gpid, gp_ggps in zip(grandparent_ids, ggp_lists):
                for ggpid in gp_ggps:
                    add_node(ggpid, -3, "great_grandparent")
                    add_link(ggpid, gpid, "parent_of")
                    if ggpid not in seen_ggp:
                        seen_ggp.add(ggpid)
                        ggp_ids.append(ggpid)

            if ggp_ids:
                ggp_children_lists = await asyncio.gather(
                    *(self.get_children(client, ggpid) for ggpid in ggp_ids)
                )
                for ggpid, gp_sibs in zip(ggp_ids, ggp_children_lists):
                    for gpsib_id in gp_sibs:
                        if gpsib_id not in seen_gp:
                            add_node(gpsib_id, -2, "grandparent_sibling")
                        add_link(ggpid, gpsib_id, "parent_of")

        # +1: children & +2: grandchildren
        child_ids = await self.get_children(client, root_id)
        for ch_id in child_ids:
            add_node(ch_id, 1, "child")
            add_link(root_id, ch_id, "parent_of")

        if child_ids:
            grandchild_lists = await asyncio.gather(
                *(self.get_children(client, ch_id) for ch_id in child_ids)
            )
            for ch_id, gch_ids in zip(child_ids, grandchild_lists):
                for gch_id in gch_ids:
                    add_node(gch_id, 2, "grandchild")
                    add_link(ch_id, gch_id, "parent_of")

        return {
            "root_id": root_id,
            "nodes": list(nodes.values()),
            "links": links,
        }

    async def build_all_trees(self, output_dir: Path, limit: int | None = None) -> None:
        output_dir.mkdir(parents=True, exist_ok=True)
        root_ids = list(self.by_id.keys())
        if limit is not None:
            root_ids = root_ids[:limit]

        singleton_count = 0
        async with httpx.AsyncClient(timeout=self.timeout, follow_redirects=True) as client:
            for idx, rid in enumerate(root_ids, start=1):
                graph = await self.build_tree_graph(client, rid)
                if len(graph["nodes"]) <= 1:
                    singleton_count += 1
                out_path = output_dir / f"{rid}.json"
                out_path.write_text(
                    json.dumps(graph, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                if idx % 250 == 0 or idx == len(root_ids):
                    print(
                        f"Processed {idx}/{len(root_ids)} trees "
                        f"(cache: {len(self._rel_cache)}, failed: {len(self._failed_keys)}, "
                        f"singletons: {singleton_count})"
                    )


async def main() -> None:
    persons = load_persons_from_dir("json")
    builder = ApiFamilyTreeBuilder(persons, concurrency=16)
    await builder.build_all_trees(output_dir=Path("trees_by_id"))


if __name__ == "__main__":
    asyncio.run(main())