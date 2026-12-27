import React, { useMemo, useState } from "react";

const RELATION_COLORS = {
  self: "#2563eb",
  parent: "#0f766e",
  spouse: "#ff0055",
  grandparent: "#0d9488",
  great_grandparent: "#14b8a6",
  grandparent_sibling: "#64748b",
  sibling: "#6366f1",
  child: "#aa6a22",
  grandchild: "#c08d0c",
};

const RELATION_TRANSLATIONS = {
  self: "",
  parent: "foreldri",
  spouse: "maki",
  grandparent: "afi/amma",
  great_grandparent: "langafi/langamma",
  grandparent_sibling: "systkin langafa/langömmu",
  sibling: "systkin",
  child: "barn",
  grandchild: "barnabarn",
};

const DIMMED_STROKE = "#cbd5e1";
const DIMMED_FILL = "#f1f5f9";
const DIMMED_TEXT = "#94a3b8";

function compareByBirthAndLabel(a, b) {
  const ya = a.birth_year ?? 9999;
  const yb = b.birth_year ?? 9999;
  if (ya !== yb) return ya - yb;
  return String(a.label || a.id).localeCompare(String(b.label || b.id), "is");
}

function getLinkEndpoints(link) {
  const sourceId = typeof link.source === "object" ? link.source.id : link.source;
  const targetId = typeof link.target === "object" ? link.target.id : link.target;
  return { sourceId, targetId, type: link.type || "parent_of" };
}

function countCrossings(rowsByGen, generations, edgePairs) {
  const pos = new Map();
  for (const gen of generations) {
    const row = rowsByGen.get(gen) || [];
    row.forEach((node, idx) => pos.set(node.id, { gen, idx }));
  }

  const bands = new Map();
  for (const [u, v] of edgePairs) {
    const pu = pos.get(u);
    const pv = pos.get(v);
    if (!pu || !pv || pu.gen === pv.gen) continue;
    const [top, bot] = pu.gen < pv.gen ? [pu, pv] : [pv, pu];
    const key = `${top.gen}:${bot.gen}`;
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push([top.idx, bot.idx]);
  }

  let crossings = 0;
  for (const edges of bands.values()) {
    for (let i = 0; i < edges.length; i++) {
      const [a1, b1] = edges[i];
      for (let j = i + 1; j < edges.length; j++) {
        const [a2, b2] = edges[j];
        if ((a1 < a2 && b1 > b2) || (a1 > a2 && b1 < b2)) {
          crossings++;
        }
      }
    }
  }
  return crossings;
}

function optimizeRowOrdering(filteredNodes, rawLinks, rootId, passes = 8) {
  const byGen = new Map();
  const nodeById = new Map();
  for (const node of filteredNodes) {
    const gen = Number.isFinite(node.generation) ? node.generation : 0;
    const copy = { ...node, generation: gen };
    nodeById.set(copy.id, copy);
    if (!byGen.has(gen)) byGen.set(gen, []);
    byGen.get(gen).push(copy);
  }

  const generations = Array.from(byGen.keys()).sort((a, b) => a - b);
  const selfId =
    rootId ||
    filteredNodes.find((n) => n.relation === "self")?.id ||
    null;

  const neighbors = new Map();
  const spouseOfSelf = new Set();
  const edgePairs = [];

  for (const id of nodeById.keys()) {
    neighbors.set(id, new Set());
  }

  for (const raw of rawLinks) {
    const { sourceId, targetId, type } = getLinkEndpoints(raw);
    if (!nodeById.has(sourceId) || !nodeById.has(targetId) || sourceId === targetId) continue;
    neighbors.get(sourceId).add(targetId);
    neighbors.get(targetId).add(sourceId);
    edgePairs.push([sourceId, targetId]);

    if (type === "spouse_of") {
      if (sourceId === selfId) spouseOfSelf.add(targetId);
      if (targetId === selfId) spouseOfSelf.add(sourceId);
    }
  }

  const rows = new Map();
  for (const gen of generations) {
    const row = [...byGen.get(gen)];
    if (gen === 0) {
      const spouses = row
        .filter((n) => n.id !== selfId && (n.relation === "spouse" || spouseOfSelf.has(n.id)))
        .sort(compareByBirthAndLabel);
      const selfNodes = row.filter((n) => n.id === selfId || n.relation === "self");
      const siblings = row
        .filter(
          (n) =>
            n.id !== selfId &&
            n.relation !== "spouse" &&
            !spouseOfSelf.has(n.id)
        )
        .sort(compareByBirthAndLabel);
      rows.set(gen, [...spouses, ...selfNodes, ...siblings]);
    } else {
      rows.set(gen, row.sort(compareByBirthAndLabel));
    }
  }

  const indexMapFor = (gen) => {
    const map = new Map();
    (rows.get(gen) || []).forEach((n, idx) => map.set(n.id, idx));
    return map;
  };

  const sortRowByBarycenter = (gen, refGens, lockSelf = false) => {
    const row = rows.get(gen);
    if (!row || row.length <= 1) return;

    const refMaps = refGens
      .filter((rg) => rows.has(rg))
      .map((rg) => ({ gen: rg, map: indexMapFor(rg) }));

    const scored = row.map((node, origIdx) => {
      const adj = neighbors.get(node.id) || new Set();
      const positions = [];
      for (const adjId of adj) {
        const adjNode = nodeById.get(adjId);
        if (!adjNode) continue;
        const ref = refMaps.find((r) => r.gen === adjNode.generation);
        if (ref && ref.map.has(adjId)) {
          positions.push(ref.map.get(adjId));
        }
      }

      let score = origIdx;
      if (positions.length > 0) {
        score = positions.reduce((a, b) => a + b, 0) / positions.length;
      }

      let group = 1;
      if (gen === 0) {
        if (node.id === selfId || node.relation === "self") group = 1;
        else if (node.relation === "spouse" || spouseOfSelf.has(node.id)) group = 0;
        else group = 2;
      }

      return { node, origIdx, score, group };
    });

    if (lockSelf && gen === 0) {
      const spouses = scored.filter((s) => s.group === 0).sort((a, b) => a.score - b.score || a.origIdx - b.origIdx);
      const selfs = scored.filter((s) => s.group === 1);
      const siblings = scored.filter((s) => s.group === 2).sort((a, b) => a.score - b.score || a.origIdx - b.origIdx);
      rows.set(gen, [...spouses, ...selfs, ...siblings].map((s) => s.node));
      return;
    }

    scored.sort((a, b) => {
      if (a.group !== b.group) return a.group - b.group;
      if (a.score !== b.score) return a.score - b.score;
      return compareByBirthAndLabel(a.node, b.node);
    });
    rows.set(gen, scored.map((s) => s.node));
  };

  let bestRows = new Map(Array.from(rows.entries()).map(([k, v]) => [k, [...v]]));
  let bestCrossings = countCrossings(bestRows, generations, edgePairs);

  for (let pass = 0; pass < passes; pass++) {
    for (let i = 1; i < generations.length; i++) {
      sortRowByBarycenter(generations[i], [generations[i - 1]], true);
    }
    for (let i = generations.length - 2; i >= 0; i--) {
      sortRowByBarycenter(generations[i], [generations[i + 1]], true);
    }

    const currentCrossings = countCrossings(rows, generations, edgePairs);
    if (currentCrossings <= bestCrossings) {
      bestCrossings = currentCrossings;
      bestRows = new Map(Array.from(rows.entries()).map(([k, v]) => [k, [...v]]));
    }
  }

  return { generations, orderedRows: bestRows, selfId };
}

function buildLinkPath(src, tgt, linkType, fanIndex = 0, fanCount = 1, nodeWidth = 170) {
  if (
    linkType === "spouse_of" ||
    (src.relation === "spouse" && tgt.relation === "spouse") ||
    Math.abs(src.y - tgt.y) < 1
  ) {
    const left = src.cx <= tgt.cx ? src : tgt;
    const right = src.cx <= tgt.cx ? tgt : src;
    const startX = left.rightX;
    const endX = right.leftX;
    const y = (left.cy + right.cy) / 2;
    const arcHeight = 20 + fanIndex * 8;
    const delta = Math.max(28, (endX - startX) * 0.45);
    return `M ${startX} ${y} C ${startX + delta} ${y - arcHeight}, ${endX - delta} ${y - arcHeight}, ${endX} ${y}`;
  }

  const isDownward = src.cy <= tgt.cy;

  const maxFanSpan = Math.min(nodeWidth * 0.48, Math.max(18, (fanCount - 1) * 14));
  const fanOffset =
    fanCount > 1
      ? ((fanIndex / (fanCount - 1)) - 0.5) * maxFanSpan
      : 0;

  const startX = src.cx + fanOffset;
  const startY = isDownward ? src.bottomY : src.topY;
  const endX = tgt.cx;
  const endY = isDownward ? tgt.topY : tgt.bottomY;

  const dy = Math.abs(endY - startY);
  const dx = Math.abs(endX - startX);

  const handleY = Math.min(dy * 0.72, Math.max(36, dy * 0.52 + Math.min(dx * 0.12, 28)));
  const cp1Y = isDownward ? startY + handleY : startY - handleY;
  const cp2Y = isDownward ? endY - handleY : endY + handleY;

  return `M ${startX} ${startY} C ${startX} ${cp1Y}, ${endX} ${cp2Y}, ${endX} ${endY}`;
}

export default function FamilyTreeGraph({
  data,
  onClick,
  showGrandparentSiblings = false,
  width = 1100,
  height = 680,
  nodeWidth = 170,
  nodeHeight = 52,
  levelGap = 138,
  siblingGap = 32,
}) {
  const [hoveredNodeId, setHoveredNodeId] = useState(null);

  const layout = useMemo(() => {
    if (!data || !Array.isArray(data.nodes) || data.nodes.length === 0) {
      return {
        nodes: [],
        links: [],
        viewBox: `0 0 ${width} ${height}`,
        svgWidth: width,
        svgHeight: height,
        generations: [],
      };
    }

    const filteredNodes = showGrandparentSiblings
      ? data.nodes
      : data.nodes.filter((node) => node.relation !== "grandparent_sibling");
    const allowedNodeIds = new Set(filteredNodes.map((n) => n.id));
    const rawLinks = Array.isArray(data.links) ? data.links : [];

    const { generations, orderedRows, selfId } = optimizeRowOrdering(
      filteredNodes,
      rawLinks,
      data.root_id
    );

    const paddingX = 60;
    const paddingY = 60;
    const maxCols = Math.max(...generations.map((g) => orderedRows.get(g).length), 1);
    const contentWidth = maxCols * nodeWidth + (maxCols - 1) * siblingGap + paddingX * 2;
    const contentHeight =
      generations.length > 1
        ? (generations.length - 1) * levelGap + nodeHeight + paddingY * 2
        : nodeHeight + paddingY * 2;

    const svgWidth = Math.max(width, contentWidth);
    const svgHeight = Math.max(height, contentHeight);

    const positionedNodes = [];
    const nodeMap = new Map();

    const gen0Row = orderedRows.get(0) || [];
    const gen0SelfIndex = gen0Row.findIndex(
      (n) => n.id === selfId || n.relation === "self"
    );

    const placeRow = (gen, rowIdx, desiredCenterX = null) => {
      const row = orderedRows.get(gen) || [];
      const rowWidth = row.length * nodeWidth + (row.length - 1) * siblingGap;
      let startX = (svgWidth - rowWidth) / 2;

      if (gen === 0 && gen0SelfIndex !== -1) {
        const desiredSelfX = (svgWidth - nodeWidth) / 2;
        const currentSelfX = startX + gen0SelfIndex * (nodeWidth + siblingGap);
        startX += desiredSelfX - currentSelfX;
      } else if (desiredCenterX !== null) {
        startX = desiredCenterX - rowWidth / 2;
      }

      const minX = paddingX;
      const maxX = Math.max(minX, svgWidth - paddingX - rowWidth);
      startX = Math.min(maxX, Math.max(minX, startX));

      const y = paddingY + rowIdx * levelGap;
      row.forEach((node, colIdx) => {
        const x = startX + colIdx * (nodeWidth + siblingGap);
        const positioned = {
          ...node,
          generation: gen,
          x,
          y,
          leftX: x,
          rightX: x + nodeWidth,
          cx: x + nodeWidth / 2,
          cy: y + nodeHeight / 2,
          topY: y,
          bottomY: y + nodeHeight,
        };
        positionedNodes.push(positioned);
        nodeMap.set(node.id, positioned);
      });
    };

    const gen0Idx = generations.indexOf(0);
    if (gen0Idx !== -1) {
      placeRow(0, gen0Idx);
    }

    for (let i = gen0Idx - 1; i >= 0; i--) {
      const gen = generations[i];
      const childRow = orderedRows.get(gen + 1) || [];
      const childCenters = childRow
        .map((n) => nodeMap.get(n.id)?.cx)
        .filter((v) => typeof v === "number");
      const targetCenter =
        childCenters.length > 0
          ? childCenters.reduce((a, b) => a + b, 0) / childCenters.length
          : svgWidth / 2;
      placeRow(gen, i, targetCenter);
    }

    for (let i = gen0Idx + 1; i < generations.length; i++) {
      const gen = generations[i];
      const parentRow = orderedRows.get(gen - 1) || [];
      const parentCenters = parentRow
        .map((n) => nodeMap.get(n.id)?.cx)
        .filter((v) => typeof v === "number");
      const targetCenter =
        parentCenters.length > 0
          ? parentCenters.reduce((a, b) => a + b, 0) / parentCenters.length
          : svgWidth / 2;
      placeRow(gen, i, targetCenter);
    }

    if (gen0Idx === -1) {
      generations.forEach((gen, rowIdx) => placeRow(gen, rowIdx));
    }

    const existingPairs = new Set();
    const spouseIds = new Set(
      positionedNodes
        .filter((n) => n.relation === "spouse" && n.generation === 0)
        .map((n) => n.id)
    );
    const selfChildIds = new Set();
    const linkCandidates = [];

    rawLinks.forEach((link, idx) => {
      const { sourceId, targetId, type: linkType } = getLinkEndpoints(link);
      if (!allowedNodeIds.has(sourceId) || !allowedNodeIds.has(targetId)) return;
      const src = nodeMap.get(sourceId);
      const tgt = nodeMap.get(targetId);
      if (!src || !tgt) return;

      existingPairs.add(`${sourceId}->${targetId}`);
      if (linkType === "spouse_of") {
        if (sourceId === selfId) spouseIds.add(targetId);
        if (targetId === selfId) spouseIds.add(sourceId);
      }
      if (linkType === "parent_of" && sourceId === selfId && tgt.generation === 1) {
        selfChildIds.add(targetId);
      }

      linkCandidates.push({
        key: `${sourceId}->${targetId}-${idx}`,
        sourceId,
        targetId,
        src,
        tgt,
        type: linkType,
      });
    });

    if (selfId && spouseIds.size > 0 && selfChildIds.size > 0) {
      for (const spouseId of spouseIds) {
        const spNode = nodeMap.get(spouseId);
        if (!spNode) continue;
        for (const childId of selfChildIds) {
          if (
            existingPairs.has(`${spouseId}->${childId}`) ||
            existingPairs.has(`${childId}->${spouseId}`)
          ) {
            continue;
          }
          const chNode = nodeMap.get(childId);
          if (!chNode) continue;
          existingPairs.add(`${spouseId}->${childId}`);
          linkCandidates.push({
            key: `spouse-child-${spouseId}->${childId}`,
            sourceId: spouseId,
            targetId: childId,
            src: spNode,
            tgt: chNode,
            type: "spouse_child",
          });
        }
      }
    }

    const groups = new Map();
    for (const item of linkCandidates) {
      const key = `${item.src.id}->${item.tgt.generation}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }

    const links = [];
    for (const group of groups.values()) {
      group.sort((a, b) => a.tgt.cx - b.tgt.cx);
      group.forEach((item, fanIndex) => {
        links.push({
          key: item.key,
          sourceId: item.sourceId,
          targetId: item.targetId,
          d: buildLinkPath(item.src, item.tgt, item.type, fanIndex, group.length, nodeWidth),
          type: item.type,
        });
      });
    }

    return {
      nodes: positionedNodes,
      links,
      viewBox: `0 0 ${svgWidth} ${svgHeight}`,
      svgWidth,
      svgHeight,
      generations,
    };
  }, [data, showGrandparentSiblings, width, height, nodeWidth, nodeHeight, levelGap, siblingGap]);

  const activeNeighborhood = useMemo(() => {
    if (!hoveredNodeId) return null;
    const connectedNodes = new Set([hoveredNodeId]);
    const connectedLinkKeys = new Set();

    for (const link of layout.links) {
      if (link.sourceId === hoveredNodeId || link.targetId === hoveredNodeId) {
        connectedLinkKeys.add(link.key);
        connectedNodes.add(link.sourceId);
        connectedNodes.add(link.targetId);
      }
    }

    return { connectedNodes, connectedLinkKeys };
  }, [hoveredNodeId, layout.links]);

  if (!data || !Array.isArray(data.nodes) || data.nodes.length === 0) {
    return (
      <div className="p-4 text-sm text-slate-500 border border-slate-200 rounded-md">
        No family tree data provided.
      </div>
    );
  }

  return (
    <div className="w-full overflow-auto border border-slate-200 rounded-lg bg-white">
      <svg
        width={layout.svgWidth}
        height={layout.svgHeight}
        viewBox={layout.viewBox}
        role="img"
        aria-label={`Family tree for ${data.root_id || "person"}`}
        className="block mx-auto"
        onMouseLeave={() => setHoveredNodeId(null)}
      >
        <g fill="none" strokeLinecap="round">
          {layout.links.map((link) => {
            const isSpouseLink = link.type === "spouse_of";
            const isSpouseChildLink = link.type === "spouse_child";
            const isDimmed =
              activeNeighborhood !== null &&
              !activeNeighborhood.connectedLinkKeys.has(link.key);

            const baseStroke = isSpouseLink
              ? RELATION_COLORS.spouse
              : isSpouseChildLink
                ? "#cbd5e1"
                : "#94a3b8";

            return (
              <path
                key={link.key}
                d={link.d}
                stroke={isDimmed ? DIMMED_STROKE : baseStroke}
                strokeWidth={isSpouseLink ? "1.8" : isSpouseChildLink ? "1.3" : "1.6"}
                strokeDasharray={isSpouseLink ? "5 4" : isSpouseChildLink ? "3 3" : undefined}
                opacity={isDimmed ? 0.3 : 1}
                style={{ transition: "opacity 120ms ease, stroke 120ms ease" }}
              />
            );
          })}
        </g>

        <g>
          {layout.nodes.map((node) => {
            const isRoot = node.id === data.root_id || node.relation === "self";
            const accent = RELATION_COLORS[node.relation] || "#475569";
            const label = String(node.label || node.id);
            const displayLabel = label.length > 22 ? `${label.slice(0, 21)}…` : label;
            const isDimmed =
              activeNeighborhood !== null &&
              !activeNeighborhood.connectedNodes.has(node.id);

            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                style={{
                  cursor: "pointer",
                  opacity: isDimmed ? 0.35 : 1,
                  transition: "opacity 120ms ease",
                }}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() =>
                  setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                }
                onClick={() => {
                  if (onClick) {
                    onClick(node.id);
                  }
                }}
              >
                <rect
                  width={nodeWidth}
                  height={nodeHeight}
                  rx="8"
                  ry="8"
                  fill={isDimmed ? DIMMED_FILL : isRoot ? "#eff6ff" : "#f8fafc"}
                  stroke={isDimmed ? DIMMED_STROKE : accent}
                  strokeWidth={isRoot ? "2.4" : "1.5"}
                />
                <text
                  x={nodeWidth / 2}
                  y={node.birth_year ? 22 : nodeHeight / 2 + 5}
                  textAnchor="middle"
                  fontSize="12.5"
                  fontWeight={isRoot ? "700" : "600"}
                  fill={isDimmed ? DIMMED_TEXT : "#0f172a"}
                >
                  {displayLabel}
                </text>
                {node.birth_year && (
                  <text
                    x={nodeWidth / 2}
                    y={39}
                    textAnchor="middle"
                    fontSize="11"
                    fill={isDimmed ? DIMMED_TEXT : "#475569"}
                  >
                    f. {node.birth_year}
                  </text>
                )}
                <title>
                  {`${label}${node.birth_year ? ` (f. ${node.birth_year})` : ""} — ${RELATION_TRANSLATIONS[node.relation]}`}
                </title>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}