/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ReactFlow,
  Controls,
  MiniMap,
  Background,
  BackgroundVariant,
  MarkerType,
  useNodesState,
  useEdgesState,
} from "@xyflow/react";
import {
  applyDagreLayout,
  applyElkLayout,
  type LayoutAlgo,
  type LayoutDir,
  type LayoutSpacing,
} from "./schemaGraphLayout";

import SchemaTableNode from "./SchemaTableNode";
import EndpointNode from "./EndpointNode";
import VersionSelector from "./VersionSelector";
import ApiGroupNav from "./ApiGroupNav";
import NodeDetailPanel from "./NodeDetailPanel";
import "./css/reactflow.css";
import {
  buildSearchString,
  getLatestEpochFeature,
  parseSelectionFromUrl,
  sortEpochFeatures,
  type SelectionMetadata,
} from "./schemaGraphUrlParams";
import {
  parseDbVersions,
  parseEndpointGraph,
  parseGraphData,
  type EndpointGraph,
  type GraphData,
  type GraphEdge,
  type GraphNode,
  type RelationType,
} from "./schemaGraphTypes";

// Import small version metadata eagerly; heavy db_v*.json and endpoints_by_group.json
// are loaded on demand to keep initial client JS minimal.
import dbVersionsData from "@/data/graphs/db_versions.json";

const nodeTypes = {
  schemaTableNode: SchemaTableNode,
  endpointNode: EndpointNode,
};

// Lazily split each DB version JSON into its own chunk (exclude db_versions.json)
const dbVersionLoaders = import.meta.glob("../../../../data/graphs/db_v[0-9]*.json") as Record<
  string,
  () => Promise<{ default: unknown }>
>;

const DB_VERSION_LOADER_MAP: Record<string, () => Promise<{ default: unknown }>> = {};
for (const [path, loader] of Object.entries(dbVersionLoaders)) {
  const match = path.match(/db_(v\d+_\d+(?:_\d+)?)\.json$/);
  if (match && match[1] !== undefined) {
    DB_VERSION_LOADER_MAP[match[1]] = loader;
  }
}

const dbVersionCache = new Map<string, Promise<GraphData>>();
function loadDbVersion(version: string): Promise<GraphData | null> {
  const cached = dbVersionCache.get(version);
  if (cached) return cached;
  const loader = DB_VERSION_LOADER_MAP[version];
  if (!loader) return Promise.resolve(null);
  const promise = loader().then((mod) => parseGraphData(mod.default));
  dbVersionCache.set(version, promise);
  promise.catch(() => {
    if (dbVersionCache.get(version) === promise) {
      dbVersionCache.delete(version);
    }
  });
  return promise;
}

let endpointGraphPromise: Promise<EndpointGraph> | null = null;
function loadEndpointGraph(): Promise<EndpointGraph> {
  if (!endpointGraphPromise) {
    endpointGraphPromise = import("@/data/graphs/endpoints_by_group.json").then(
      (mod) => parseEndpointGraph(mod.default),
    );
    endpointGraphPromise.catch(() => {
      endpointGraphPromise = null;
    });
  }
  return endpointGraphPromise;
}

// Extract version metadata from generated db_versions.json
const dbVersionsMeta = parseDbVersions(dbVersionsData);

const ALL_DB_VERSIONS = dbVersionsMeta.sortedVersions;
const MAJOR_VERSIONS = dbVersionsMeta.majorVersions;
const SORTED_MAJOR_KEYS = Object.keys(MAJOR_VERSIONS).sort(
  (a, b) => parseInt(a.replace("v", ""), 10) - parseInt(b.replace("v", ""), 10),
);
const DEFAULT_MAJOR = SORTED_MAJOR_KEYS[SORTED_MAJOR_KEYS.length - 1] ?? "";
const DEFAULT_VERSION =
  MAJOR_VERSIONS[DEFAULT_MAJOR]?.latest ??
  ALL_DB_VERSIONS[ALL_DB_VERSIONS.length - 1] ??
  "";

function buildSelectionMetadata(
  endpointData: EndpointGraph | null,
): SelectionMetadata {
  const allFeatures = endpointData?.featureVariants.allFeatures ?? [];
  const activeFeatures = endpointData?.featureVariants.activeFeatures ?? [];
  return {
    allDbVersions: ALL_DB_VERSIONS,
    majorVersions: MAJOR_VERSIONS,
    defaultMajor: DEFAULT_MAJOR,
    defaultDbVersion: DEFAULT_VERSION,
    endpointGroups: endpointData?.groups ?? {},
    allFeatures,
    activeFeatures,
    defaultEndpointVersion: getLatestEpochFeature(allFeatures),
  };
}

const BASE_SELECTION_METADATA: SelectionMetadata = buildSelectionMetadata(null);

type EdgeStyle = "bezier" | "smoothstep" | "straight";

const EDGE_BASE_COLOR = "oklch(0.65 0.15 250)";

/** Add arrow marker to edges */
function enrichEdges(edges: GraphEdge[], edgeStyle: EdgeStyle): GraphEdge[] {
  return edges.map((edge) => ({
    ...edge,
    type: edgeStyle === "bezier" ? undefined : edgeStyle,
    label: undefined,
    animated: false,
    markerEnd: {
      type: MarkerType.ArrowClosed,
      width: 16,
      height: 16,
      color: EDGE_BASE_COLOR,
    },
    style: {
      stroke: EDGE_BASE_COLOR,
      strokeWidth: 1.5,
    },
  }));
}

/** Compute endpoint node view for a given version.
 *
 * "genesis": revert to the state WITHOUT any epoch feature.
 *   - Remove fields where diffStatus === "added" (only exist with epoch feature)
 *   - Keep fields where diffStatus === "removed", clear annotations
 *   - Revert "changed" fields to diffDetail.withoutFeature type
 *
 * Any non-genesis version: keep data as-is.
 */
function computeEndpointVersionView(nodes: GraphNode[], version: string): GraphNode[] {
  if (version !== "genesis") return nodes;

  return nodes.map((node) => {
    const data = { ...node.data };
    data.fields = data.fields
      .filter((f) => f.diffStatus !== "added")
      .map((f) => {
        if (
          f.diffStatus === "changed" &&
          "diffDetail" in f &&
          f.diffDetail?.withoutFeature
        ) {
          const { diffDetail: _diffDetail, ...field } = f;
          return {
            ...field,
            type: f.diffDetail.withoutFeature,
            diffStatus: null,
          };
        }
        if (f.diffStatus) {
          if ("diffDetail" in f) {
            const { diffDetail: _diffDetail, ...field } = f;
            return { ...field, diffStatus: null };
          }
          return { ...f, diffStatus: null };
        }
        return f;
      });
    return { ...node, data };
  });
}

/** Apply version diff highlighting to nodes */
function applyDiffToNodes(nodes: GraphNode[], version: string): GraphNode[] {
  const diffs = dbVersionsMeta.diffs;
  const diffKeys = Object.keys(diffs);
  const relevantKey = diffKeys.find((k) => k.endsWith(`_to_${version}`));
  if (!relevantKey) return nodes;

  const diff = diffs[relevantKey];
  if (!diff) return nodes;
  return nodes.map((node) => {
    const tableDiff = diff[node.id];
    if (!tableDiff) return node;

    const data = { ...node.data };
    data.diffStatus = tableDiff.status;

    if (data.fields) {
      data.fields = data.fields.map((f) => ({
        ...f,
        diffStatus: tableDiff.addedFields?.includes(f.name)
          ? "added"
          : tableDiff.removedFields?.includes(f.name)
            ? "removed"
            : tableDiff.changedFields?.includes(f.name)
              ? "changed"
              : null,
      }));
    }

    return { ...node, data };
  });
}

/**
 * BFS で親テーブル (ancestor) と子テーブル (descendant) を収集する。
 * edge.source → edge.target は FK テーブル → 参照先 PK テーブル の方向。
 *
 * DB 用語:
 *   親テーブル (ancestor)   = 参照される側 (PK 側) — 選択ノードの FK が指す先
 *   子テーブル (descendant) = 参照する側 (FK 側)   — 選択ノードを FK で参照するテーブル
 *
 * 選択ノードが order (FK: user_id) の場合:
 *   ancestor  → outgoing edges の target = user (PK側) = 親 ✓
 *   descendant → incoming edges の source = order_item (FKでorderを参照) = 子 ✓
 */
function computeRelatedNodes(
  nodeId: string,
  edges: GraphEdge[],
): { ancestors: Map<string, number>; descendants: Map<string, number> } {
  const ancestors = new Map<string, number>();
  const descendants = new Map<string, number>();

  // 親テーブル BFS: outgoing edges で辿る (自分が FK 側 → 参照先 PK 側)
  const aq: [string, number][] = [[nodeId, 0]];
  while (aq.length > 0) {
    const [cur, depth] = aq.shift()!;
    for (const e of edges) {
      if (e.source === cur && !ancestors.has(e.target) && e.target !== nodeId) {
        ancestors.set(e.target, depth + 1);
        aq.push([e.target, depth + 1]);
      }
    }
  }

  // 子テーブル BFS: incoming edges で辿る (自分が PK 側 ← FK を持つテーブルが source)
  const dq: [string, number][] = [[nodeId, 0]];
  while (dq.length > 0) {
    const [cur, depth] = dq.shift()!;
    for (const e of edges) {
      if (
        e.target === cur &&
        !descendants.has(e.source) &&
        e.source !== nodeId
      ) {
        descendants.set(e.source, depth + 1);
        dq.push([e.source, depth + 1]);
      }
    }
  }

  return { ancestors, descendants };
}

function getEndpointGraphData(
  endpointGraphData: EndpointGraph | null,
  groupName: string,
  endpointName: string,
): GraphData | null {
  if (!endpointGraphData) return null;
  const groups = endpointGraphData.groups;
  const group = groups[groupName];
  if (!group) return null;
  const ep = group.endpoints.find((e) => e.name === endpointName);
  if (!ep) return null;

  return { nodes: ep.nodes, edges: ep.edges };
}

import type { GraphMode } from "./schemaGraphTypes";
export type { GraphMode };

export interface SchemaGraphProps {
  initialMode?: GraphMode;
}

export default function SchemaGraph({
  initialMode = "database",
}: SchemaGraphProps) {
  const [endpointGraphData, setEndpointGraphData] =
    useState<EndpointGraph | null>(null);

  const selectionMetadata = useMemo(
    () => buildSelectionMetadata(endpointGraphData),
    [endpointGraphData],
  );

  const [initialSelection] = useState(() => {
    if (typeof window === "undefined") {
      return parseSelectionFromUrl("", BASE_SELECTION_METADATA, initialMode);
    }
    return parseSelectionFromUrl(
      window.location.search,
      BASE_SELECTION_METADATA,
      initialMode,
    );
  });

  const [mode, setMode] = useState<GraphMode>(initialSelection.mode);
  const [selectedMajor, setSelectedMajor] = useState(initialSelection.selectedMajor);
  const [dbVersion, setDbVersion] = useState(initialSelection.dbVersion);
  const [endpointVersion, setEndpointVersion] = useState<string>(
    initialSelection.endpointVersion,
  );
  const [selectedGroup, setSelectedGroup] = useState<string>(
    initialSelection.selectedGroup,
  );
  const [selectedEndpoint, setSelectedEndpoint] = useState<string>(
    initialSelection.selectedEndpoint,
  );
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);

  // Layout controls
  const [edgeStyle, setEdgeStyle] = useState<EdgeStyle>("bezier");
  const [layoutDir, setLayoutDir] = useState<LayoutDir>("LR");
  const [layoutSpacing, setLayoutSpacing] = useState<LayoutSpacing>("normal");
  const [layoutAlgo, setLayoutAlgo] = useState<LayoutAlgo>("dagre");

  // Selected node ID for relation highlight (separate from detail panel)
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(
    null,
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<GraphNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<GraphEdge>([]);

  // Load heavy endpoints_by_group.json (~1 MB) only when user views endpoints mode
  useEffect(() => {
    if (mode !== "endpoints" || endpointGraphData) return;
    let cancelled = false;
    void loadEndpointGraph()
      .then((loaded) => {
        if (cancelled) return;
        setEndpointGraphData(loaded);
        const fullMeta = buildSelectionMetadata(loaded);
        const search = typeof window === "undefined" ? "" : window.location.search;
        const resolved = parseSelectionFromUrl(search, fullMeta, initialMode);
        if (resolved.selectedGroup) setSelectedGroup(resolved.selectedGroup);
        if (resolved.selectedEndpoint) setSelectedEndpoint(resolved.selectedEndpoint);
        if (resolved.endpointVersion) setEndpointVersion(resolved.endpointVersion);
      })
      .catch((err) => {
        console.error("Failed to load endpoint schema graph:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, endpointGraphData, initialMode]);

  const groupList = useMemo(() => {
    const groups = endpointGraphData?.groups ?? {};
    return Object.keys(groups).sort();
  }, [endpointGraphData]);

  const minorVersionsForMajor = useMemo(
    () =>
      selectedMajor === ""
        ? []
        : MAJOR_VERSIONS[selectedMajor]?.versions ?? [],
    [selectedMajor],
  );

  const endpointList = useMemo(() => {
    if (!selectedGroup || !endpointGraphData) return [];
    const groups = endpointGraphData.groups;
    const group = groups[selectedGroup];
    if (!group) return [];
    return group.endpoints.map((e) => e.name).sort();
  }, [selectedGroup, endpointGraphData]);

  const endpointVersionList = useMemo(() => {
    return sortEpochFeatures(endpointGraphData?.featureVariants.allFeatures ?? []);
  }, [endpointGraphData]);

  const endpointVersionLabels = useMemo((): Record<string, string> => {
    const labels: Record<string, string> = {};
    for (const f of endpointGraphData?.featureVariants.allFeatures ?? []) {
      labels[f] = f;
    }
    return labels;
  }, [endpointGraphData]);

  useEffect(() => {
    if (mode !== "endpoints") return;
    if (endpointVersionList.length === 0) {
      if (endpointVersion !== "") setEndpointVersion("");
      return;
    }
    if (!endpointVersionList.includes(endpointVersion)) {
      const latestVersion = getLatestEpochFeature(endpointVersionList);
      if (latestVersion !== "") setEndpointVersion(latestVersion);
    }
  }, [mode, endpointVersion, endpointVersionList]);

  // Load + layout graph data
  useEffect(() => {
    let cancelled = false;

    async function load() {
      let graphData: GraphData | null = null;

      if (mode === "database") {
        const versionData = await loadDbVersion(dbVersion);
        if (cancelled) return;
        if (versionData) {
          graphData = {
            nodes: [...versionData.nodes],
            edges: [...versionData.edges],
          };
        }
      } else if (mode === "endpoints" && selectedGroup && selectedEndpoint) {
        graphData = getEndpointGraphData(
          endpointGraphData,
          selectedGroup,
          selectedEndpoint,
        );
      }

      if (graphData) {
        let layoutNodes = graphData.nodes;
        let layoutEdges = graphData.edges;

        if (mode === "database") {
          layoutNodes = applyDiffToNodes(layoutNodes, dbVersion);
        } else if (mode === "endpoints") {
          layoutNodes = computeEndpointVersionView(
            layoutNodes,
            endpointVersion,
          );
        }

        if (layoutAlgo === "dagre") {
          layoutNodes = applyDagreLayout(
            layoutNodes,
            layoutEdges,
            layoutDir,
            layoutSpacing,
          );
        } else {
          try {
            layoutNodes = await applyElkLayout(
              layoutNodes,
              layoutEdges,
              layoutAlgo,
              layoutDir,
              layoutSpacing,
            );
          } catch (err) {
            console.warn("ELK layout failed, falling back to dagre:", err);
            layoutNodes = applyDagreLayout(
              layoutNodes,
              layoutEdges,
              layoutDir,
              layoutSpacing,
            );
          }
        }

        layoutEdges = enrichEdges(layoutEdges, edgeStyle);

        if (!cancelled) {
          setNodes(layoutNodes);
          setEdges(layoutEdges);
          setSelectedNode(null);
          setHighlightedNodeId(null);
        }
      } else if (mode === "endpoints" && !selectedEndpoint) {
        if (!cancelled) {
          setNodes([]);
          setEdges([]);
          setSelectedNode(null);
          setHighlightedNodeId(null);
        }
      }
    }

    void load().catch((err) => {
      console.error("Failed to load schema graph:", err);
    });
    return () => {
      cancelled = true;
    };
  }, [
    mode,
    dbVersion,
    endpointGraphData,
    endpointVersion,
    selectedGroup,
    selectedEndpoint,
    layoutAlgo,
    layoutDir,
    layoutSpacing,
    edgeStyle,
    setNodes,
    setEdges,
  ]);

  useEffect(() => {
    if (mode === "endpoints" && !selectedGroup && groupList.length > 0) {
      const firstGroup = groupList[0];
      if (firstGroup !== undefined) setSelectedGroup(firstGroup);
    }
  }, [mode, selectedGroup, groupList]);

  useEffect(() => {
    if (endpointList.length > 0 && !endpointList.includes(selectedEndpoint)) {
      const firstEndpoint = endpointList[0];
      if (firstEndpoint !== undefined) setSelectedEndpoint(firstEndpoint);
    }
  }, [endpointList, selectedEndpoint]);

  // URL クエリパラメータの同期 (URLSearchParams + history.replaceState)
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (mode === "endpoints" && !endpointGraphData) return;

    const newSearch = buildSearchString(
      {
        mode,
        selectedMajor,
        dbVersion,
        endpointVersion,
        selectedGroup,
        selectedEndpoint,
      },
      window.location.search,
    );

    const currentSearch = window.location.search.replace(/^\?/, "");
    if (newSearch !== currentSearch) {
      const newUrl = `${window.location.pathname}${newSearch ? `?${newSearch}` : ""}${window.location.hash}`;
      window.history.replaceState(window.history.state, "", newUrl);
    }
  }, [mode, dbVersion, selectedMajor, selectedGroup, selectedEndpoint, endpointVersion, endpointGraphData]);

  // ブラウザの「戻る / 進む」履歴遷移 (popstate) のハンドリング
  useEffect(() => {
    const handlePopState = () => {
      const sel = parseSelectionFromUrl(
        window.location.search,
        selectionMetadata,
        initialMode,
      );
      setMode(sel.mode);
      setSelectedMajor(sel.selectedMajor);
      setDbVersion(sel.dbVersion);
      setEndpointVersion(sel.endpointVersion);
      if (sel.selectedGroup) setSelectedGroup(sel.selectedGroup);
      if (sel.selectedEndpoint) setSelectedEndpoint(sel.selectedEndpoint);
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [initialMode, selectionMetadata]);

  // 選択ノードに基づいて祖先・子孫をハイライト
  useEffect(() => {
    if (!highlightedNodeId) {
      // ハイライト解除 — relationType を undefined に戻す（null だと opacity-30 が適用される）
      setNodes((nds) =>
        nds.map((n) => {
          const {
            relationType: _relationType,
            relationDepth: _relationDepth,
            ...data
          } = n.data;
          return { ...n, data };
        }),
      );
      setEdges((eds) =>
        eds.map((e) => ({
          ...e,
          style: { stroke: EDGE_BASE_COLOR, strokeWidth: 1.5 },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: EDGE_BASE_COLOR,
          },
          animated: false,
          opacity: 1,
        })),
      );
      return;
    }

    setNodes((nds) => {
      const related = computeRelatedNodes(highlightedNodeId, edges);
      return nds.map((n) => {
        let relationType: RelationType | null = null;
        let relationDepth = 0;
        if (n.id === highlightedNodeId) {
          relationType = "selected";
        } else if (related.ancestors.has(n.id)) {
          relationType = "ancestor";
          relationDepth = related.ancestors.get(n.id)!;
        } else if (related.descendants.has(n.id)) {
          relationType = "descendant";
          relationDepth = related.descendants.get(n.id)!;
        }
        return {
          ...n,
          data: { ...n.data, relationType, relationDepth },
        };
      });
    });

    setEdges((eds) => {
      const related = computeRelatedNodes(highlightedNodeId, eds);
      const allRelatedIds = new Set([
        highlightedNodeId,
        ...related.ancestors.keys(),
        ...related.descendants.keys(),
      ]);
      return eds.map((e) => {
        const isRelated =
          allRelatedIds.has(e.source) && allRelatedIds.has(e.target);
        const isDirect =
          e.source === highlightedNodeId || e.target === highlightedNodeId;
        if (isRelated) {
          const color = isDirect
            ? "oklch(0.65 0.2 145)"
            : "oklch(0.65 0.15 220)";
          return {
            ...e,
            style: { stroke: color, strokeWidth: isDirect ? 2.5 : 1.8 },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 16,
              height: 16,
              color,
            },
            animated: isDirect,
            opacity: 1,
          };
        }
        return {
          ...e,
          style: { stroke: EDGE_BASE_COLOR, strokeWidth: 1 },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: EDGE_BASE_COLOR,
          },
          animated: false,
          opacity: 0.2,
        };
      });
    });
  }, [highlightedNodeId]);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: GraphNode) => {
      setSelectedNode(node);
      setHighlightedNodeId((prev) => (prev === node.id ? null : node.id));
    },
    [edges],
  );

  const onPaneClick = useCallback(() => {
    setSelectedNode(null);
    setHighlightedNodeId(null);
  }, []);

  return (
    <div className="w-full h-[calc(100vh-14rem)] min-h-[650px] flex flex-col gap-2 relative">
        {/* Top controls */}
      <div className="flex flex-wrap items-center gap-4 px-1">
        {/* Mode tabs */}
        <div
          role="tablist"
          className="flex items-center gap-2 rounded-lg border border-base-300 bg-base-200/60 p-1"
        >
          <button
            id="schema-mode-database"
            role="tab"
            className={`btn btn-sm ${mode === "database" ? "btn-primary" : "btn-ghost"}`}
            onClick={() => setMode("database")}
          >
            Database Tables
          </button>
          <button
            id="schema-mode-endpoints"
            role="tab"
            className={`btn btn-sm ${mode === "endpoints" ? "btn-primary" : "btn-ghost"}`}
            onClick={() => setMode("endpoints")}
          >
            API Endpoints
          </button>
        </div>

        {/* Database-mode controls */}
        {mode === "database" && (
          <VersionSelector
            majorVersions={SORTED_MAJOR_KEYS}
            {...(selectedMajor === "" ? {} : { selectedMajor })}
            onMajorChange={(major) => {
              setSelectedMajor(major);
              setDbVersion(MAJOR_VERSIONS[major]?.latest ?? "");
            }}
            versions={minorVersionsForMajor}
            selected={dbVersion}
            onChange={setDbVersion}
          />
        )}

        {/* Endpoint-mode controls */}
        {mode === "endpoints" && (
          <ApiGroupNav
            groups={groupList}
            selectedGroup={selectedGroup}
            onGroupChange={(g) => {
              setSelectedGroup(g);
              setSelectedEndpoint("");
            }}
            endpoints={endpointList}
            selectedEndpoint={selectedEndpoint}
            onEndpointChange={setSelectedEndpoint}
          />
        )}

        {/* Endpoint version selector */}
        {mode === "endpoints" && endpointVersionList.length > 0 && (
          <VersionSelector
            versions={endpointVersionList}
            selected={endpointVersion}
            onChange={setEndpointVersion}
            labels={endpointVersionLabels}
            label="Version:"
          />
        )}

        {/* Stats */}
        <div className="ml-auto text-xs text-base-content/50">
          {nodes.length} nodes / {edges.length} edges
        </div>
      </div>

      {/* Layout controls bar */}
      <div className="flex flex-wrap items-center gap-5 px-1">
        {/* Direction */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-base-content/50 font-medium">
            Direction
          </span>
          <div className="flex items-center gap-1">
            <button
              id="schema-dir-lr"
              className={`btn btn-xs ${layoutDir === "LR" ? "btn-neutral" : "btn-ghost"}`}
              onClick={() => setLayoutDir("LR")}
              title="Left to Right"
            >
              LR →
            </button>
            <button
              id="schema-dir-tb"
              className={`btn btn-xs ${layoutDir === "TB" ? "btn-neutral" : "btn-ghost"}`}
              onClick={() => setLayoutDir("TB")}
              title="Top to Bottom"
            >
              TB ↓
            </button>
          </div>
        </div>

        {/* Spacing */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-base-content/50 font-medium">
            Spacing
          </span>
          <div className="flex items-center gap-1">
            {(["compact", "normal", "spacious"] as LayoutSpacing[]).map((s) => (
              <button
                key={s}
                id={`schema-spacing-${s}`}
                className={`btn btn-xs ${layoutSpacing === s ? "btn-neutral" : "btn-ghost"}`}
                onClick={() => setLayoutSpacing(s)}
              >
                {s === "compact"
                  ? "Compact"
                  : s === "normal"
                    ? "Normal"
                    : "Spacious"}
              </button>
            ))}
          </div>
        </div>

        {/* Edge style */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-base-content/50 font-medium">
            Edge
          </span>
          <div className="flex items-center gap-1">
            {(["bezier", "smoothstep", "straight"] as EdgeStyle[]).map((es) => (
              <button
                key={es}
                id={`schema-edge-${es}`}
                className={`btn btn-xs ${edgeStyle === es ? "btn-neutral" : "btn-ghost"}`}
                onClick={() => setEdgeStyle(es)}
              >
                {es === "bezier"
                  ? "Bezier"
                  : es === "smoothstep"
                    ? "Step"
                    : "Straight"}
              </button>
            ))}
          </div>
        </div>

        {/* Layout algorithm */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-base-content/50 font-medium">
            Algorithm
          </span>
          <div className="flex items-center gap-1">
            <button
              id="schema-algo-dagre"
              className={`btn btn-xs ${layoutAlgo === "dagre" ? "btn-neutral" : "btn-ghost"}`}
              onClick={() => setLayoutAlgo("dagre")}
              title="Dagre: 高速・軽量"
            >
              Dagre
            </button>
            <button
              id="schema-algo-elk"
              className={`btn btn-xs ${layoutAlgo === "elk-layered" ? "btn-neutral" : "btn-ghost"}`}
              onClick={() => setLayoutAlgo("elk-layered")}
              title="ELK Layered: 交差最小化に優秀"
            >
              ELK
            </button>
            <button
              id="schema-algo-tree"
              className={`btn btn-xs ${layoutAlgo === "elk-mrtree" ? "btn-neutral" : "btn-ghost"}`}
              onClick={() => setLayoutAlgo("elk-mrtree")}
              title="ELK MrTree: ツリー構造向け"
            >
              Tree
            </button>
          </div>
        </div>

        {highlightedNodeId && (
          <div className="flex items-center gap-2 ml-auto text-[10px]">
            <span className="text-base-content/50">ノード選択中:</span>
            <span className="font-mono text-primary">{highlightedNodeId}</span>
            <button
              className="btn btn-ghost btn-xs"
              onClick={() => setHighlightedNodeId(null)}
            >
              ✕
            </button>
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 px-1 text-[10px] text-base-content/50">
        {mode === "database" && (
          <>
            <span>
              <span className="inline-block w-2 h-2 rounded-full bg-warning mr-1"></span>
              PK = Primary Key
            </span>
            <span>
              <span className="inline-block w-2 h-2 rounded-full bg-secondary mr-1"></span>
              FK = Foreign Key
            </span>
            <span>
              <span className="inline-block w-2 h-2 rounded-full bg-info mr-1"></span>
              EV = Env reference
            </span>
            <span>Arrow: FK → referenced PK table</span>
            {Object.keys(dbVersionsMeta.diffs).some((k) =>
              k.endsWith(`_to_${dbVersion}`),
            ) && (
              <>
                <span className="border-l border-base-300 pl-3">
                  <span className="inline-block w-2 h-2 rounded bg-success/30 mr-1"></span>
                  Added
                </span>
                <span>
                  <span className="inline-block w-2 h-2 rounded bg-warning/30 mr-1"></span>
                  Changed
                </span>
              </>
            )}
            <span className="border-l border-base-300 pl-3">
              <span className="inline-block w-2 h-2 rounded border-2 border-warning bg-warning/10 mr-1"></span>
              親テーブル
            </span>
            <span>
              <span className="inline-block w-2 h-2 rounded border-2 border-success bg-success/10 mr-1"></span>
              子テーブル
            </span>
            <span className="text-base-content/35">
              (クリックで関連ハイライト)
            </span>
          </>
        )}
        {mode === "endpoints" && (
          <>
            <span>
              <span className="inline-block w-3 h-2 rounded bg-info mr-1"></span>
              Request struct
            </span>
            <span>
              <span className="inline-block w-3 h-2 rounded bg-success mr-1"></span>
              Response struct
            </span>
            <span>
              <span className="inline-block w-3 h-2 rounded bg-neutral mr-1"></span>
              Data type
            </span>
            <span>Arrow: field type → nested struct</span>
            {endpointVersion !== "genesis" && endpointVersionList.length > 0 && (
              <>
                <span className="border-l border-base-300 pl-3">
                  <span className="inline-block w-2 h-2 rounded bg-success/30 mr-1"></span>
                  + Added
                </span>
                <span>
                  <span className="inline-block w-2 h-2 rounded bg-error/30 mr-1"></span>
                  - Removed
                </span>
                <span>
                  <span className="inline-block w-2 h-2 rounded bg-warning/30 mr-1"></span>
                  ~ Changed
                </span>
                <span className="text-base-content/35">changes from genesis</span>
              </>
            )}
          </>
        )}
      </div>

      {/* Graph area */}
      <div className="flex-1 rounded-xl border border-base-300 overflow-hidden relative">
        {nodes.length > 0 ? (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.1, maxZoom: 1.2 }}
            minZoom={0.02}
            maxZoom={3}
          >
            <Controls />
            <MiniMap
              nodeStrokeWidth={3}
              pannable
              zoomable
              style={{ width: 150, height: 100 }}
            />
            <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
          </ReactFlow>
        ) : (
          <div className="flex items-center justify-center h-full text-base-content/40">
            {mode === "endpoints"
              ? "Select an API group and endpoint to view the graph"
              : "No data available"}
          </div>
        )}

        {/* Detail panel overlay */}
        {selectedNode && (
          <NodeDetailPanel
            node={selectedNode}
            mode={mode}
            onClose={() => setSelectedNode(null)}
          />
        )}
      </div>
    </div>
  );
}
