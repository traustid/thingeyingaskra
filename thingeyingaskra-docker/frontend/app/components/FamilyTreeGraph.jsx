import React, { useMemo } from "react";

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

const RELATION_ORDER = {
  great_grandparent: 0,
  grandparent: 1,
  grandparent_sibling: 2,
  parent: 3,
  spouse: 4,
  self: 5,
  sibling: 6,
  child: 7,
  grandchild: 8,
};

function compareByBirthAndLabel(a, b) {
  const ya = a.birth_year ?? 9999;
  const yb = b.birth_year ?? 9999;
  if (ya !== yb) return ya - yb;
  return String(a.label || a.id).localeCompare(String(b.label || b.id), "is");
}

function orderGenerationRow(row, gen, rootId) {
  if (gen !== 0) {
    return [...row].sort((a, b) => {
      const ra = RELATION_ORDER[a.relation] ?? 99;
      const rb = RELATION_ORDER[b.relation] ?? 99;
      if (ra !== rb) return ra - rb;
      return compareByBirthAndLabel(a, b);
    });
  }

  const spouses = [];
  const selfNodes = [];
  const siblings = [];
  const others = [];

  for (const node of row) {
    const isSelf = node.id === rootId || node.relation === "self";
    if (isSelf) {
      selfNodes.push(node);
    } else if (node.relation === "spouse") {
      spouses.push(node);
    } else if (node.relation === "sibling") {
      siblings.push(node);
    } else {
      others.push(node);
    }
  }

  spouses.sort(compareByBirthAndLabel);
  siblings.sort(compareByBirthAndLabel);
  others.sort((a, b) => {
    const ra = RELATION_ORDER[a.relation] ?? 99;
    const rb = RELATION_ORDER[b.relation] ?? 99;
    if (ra !== rb) return ra - rb;
    return compareByBirthAndLabel(a, b);
  });

  return [...spouses, ...selfNodes, ...siblings, ...others];
}

function buildLinkPath(src, tgt, linkType) {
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
    const delta = Math.max(24, (endX - startX) * 0.45);
    return `M ${startX} ${y} C ${startX + delta} ${y - 18}, ${endX - delta} ${y - 18}, ${endX} ${y}`;
  }

  const isDownward = src.cy <= tgt.cy;
  const startX = src.cx;
  const startY = isDownward ? src.bottomY : src.topY;
  const endX = tgt.cx;
  const endY = isDownward ? tgt.topY : tgt.bottomY;
  const midY = (startY + endY) / 2;

  return `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`;
}

export default function FamilyTreeGraph({
  data,
  onClick,
  showGrandparentSiblings = false,
  width = 1100,
  height = 680,
  nodeWidth = 170,
  nodeHeight = 52,
  levelGap = 120,
  siblingGap = 28,
}) {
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

    const byGen = new Map();
    for (const node of filteredNodes) {
      const gen = Number.isFinite(node.generation) ? node.generation : 0;
      if (!byGen.has(gen)) byGen.set(gen, []);
      byGen.get(gen).push(node);
    }

    const generations = Array.from(byGen.keys()).sort((a, b) => a - b);
    const orderedRows = new Map();
    for (const gen of generations) {
      orderedRows.set(gen, orderGenerationRow(byGen.get(gen), gen, data.root_id));
    }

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
      (n) => n.id === data.root_id || n.relation === "self"
    );

    generations.forEach((gen, rowIdx) => {
      const row = orderedRows.get(gen);
      const rowWidth = row.length * nodeWidth + (row.length - 1) * siblingGap;
      let startX = (svgWidth - rowWidth) / 2;

      if (gen === 0 && gen0SelfIndex !== -1) {
        const desiredSelfX = (svgWidth - nodeWidth) / 2;
        const currentSelfX = startX + gen0SelfIndex * (nodeWidth + siblingGap);
        const shift = desiredSelfX - currentSelfX;
        const minX = paddingX;
        const maxX = svgWidth - paddingX - rowWidth;
        startX = Math.min(maxX, Math.max(minX, startX + shift));
      }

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
    });

    const rawLinks = Array.isArray(data.links) ? data.links : [];
    const existingPairs = new Set();
    const selfId =
      data.root_id ||
      positionedNodes.find((n) => n.relation === "self")?.id ||
      null;

    const spouseIds = new Set(
      positionedNodes
        .filter((n) => n.relation === "spouse" && n.generation === 0)
        .map((n) => n.id)
    );
    const selfChildIds = new Set();

    const normalizedLinks = rawLinks
      .map((link, idx) => {
        const sourceId = typeof link.source === "object" ? link.source.id : link.source;
        const targetId = typeof link.target === "object" ? link.target.id : link.target;
        if (!allowedNodeIds.has(sourceId) || !allowedNodeIds.has(targetId)) return null;

        const src = nodeMap.get(sourceId);
        const tgt = nodeMap.get(targetId);
        if (!src || !tgt) return null;

        const linkType = link.type || "parent_of";
        existingPairs.add(`${sourceId}->${targetId}`);
        if (linkType === "spouse_of") {
          if (sourceId === selfId) spouseIds.add(targetId);
          if (targetId === selfId) spouseIds.add(sourceId);
        }
        if (linkType === "parent_of" && sourceId === selfId && tgt.generation === 1) {
          selfChildIds.add(targetId);
        }

        return {
          key: `${sourceId}->${targetId}-${idx}`,
          d: buildLinkPath(src, tgt, linkType),
          type: linkType,
        };
      })
      .filter(Boolean);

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
          normalizedLinks.push({
            key: `spouse-child-${spouseId}->${childId}`,
            d: buildLinkPath(spNode, chNode, "spouse_child"),
            type: "spouse_child",
          });
        }
      }
    }

    return {
      nodes: positionedNodes,
      links: normalizedLinks,
      viewBox: `0 0 ${svgWidth} ${svgHeight}`,
      svgWidth,
      svgHeight,
      generations,
    };
  }, [data, showGrandparentSiblings, width, height, nodeWidth, nodeHeight, levelGap, siblingGap]);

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
      >
        <g fill="none" strokeLinecap="round">
          {layout.links.map((link) => {
            const isSpouseLink = link.type === "spouse_of";
            const isSpouseChildLink = link.type === "spouse_child";
            return (
              <path
                key={link.key}
                d={link.d}
                stroke={
                  isSpouseLink
                    ? RELATION_COLORS.spouse
                    : isSpouseChildLink
                      ? "#cbd5e1"
                      : "#94a3b8"
                }
                strokeWidth={isSpouseLink ? "1.8" : isSpouseChildLink ? "1.3" : "1.6"}
                strokeDasharray={isSpouseLink ? "5 4" : isSpouseChildLink ? "3 3" : undefined}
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

            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                style={{ cursor: "pointer" }}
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
                  fill={isRoot ? "#eff6ff" : "#f8fafc"}
                  stroke={accent}
                  strokeWidth={isRoot ? "2.4" : "1.5"}
                />
                <text
                  x={nodeWidth / 2}
                  y={node.birth_year ? 22 : nodeHeight / 2 + 5}
                  textAnchor="middle"
                  fontSize="12.5"
                  fontWeight={isRoot ? "700" : "600"}
                  fill="#0f172a"
                >
                  {displayLabel}
                </text>
                {node.birth_year && (
                  <text
                    x={nodeWidth / 2}
                    y={39}
                    textAnchor="middle"
                    fontSize="11"
                    fill="#475569"
                  >
                    f. {node.birth_year}
                  </text>
                )}
                <title>
                  {`${label}${node.birth_year ? ` (f. ${node.birth_year})` : ""} — ${node.relation} [gen ${node.generation}]`}
                </title>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}