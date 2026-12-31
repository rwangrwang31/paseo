import { Modal } from "@/components/ui/modal";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Image,
  Pressable,
  StyleSheet as RNStyleSheet,
  ScrollView,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import Code from "lucide-react-native/icons/code";
import Workflow from "lucide-react-native/icons/workflow";
import X from "lucide-react-native/icons/x";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import type { Theme } from "@/styles/theme";
import type { MarkdownFenceRendererProps } from "./types";
import type { MermaidRenderRequest } from "./render-model";
import { mermaidRuntimeHtml } from "./runtime/html.gen";
import {
  parseMermaidRuntimeMessage,
  serializeMermaidRuntimeRenderMessage,
  type MermaidRuntimeRenderMessage,
  type MermaidRuntimeMessage,
} from "./runtime/messages";
import { MermaidRuntimeRequestDriver } from "./runtime/request-driver";
import { useMermaidRenderModel } from "./use-render-model";
import { getDiagramPreviewStyle } from "./presentation";
import { previews, previewKey, type DiagramPreview } from "./preview-queue";
import { containsUnsafeMermaidSource } from "./source-policy";

interface MermaidFenceHostImplProps extends MarkdownFenceRendererProps {
  colorScheme?: "light" | "dark";
}

const WEBVIEW_SOURCE = { html: mermaidRuntimeHtml };
const WEBVIEW_ORIGIN_WHITELIST = ["*"];

interface MermaidWebViewProps {
  request: MermaidRenderRequest | null;
  interactive: boolean;
  onRendered: (message: Extract<MermaidRuntimeMessage, { type: "rendered" }>) => void;
  snapshot?: boolean;
  onLost?: () => void;
  onRenderFailed: (revision: number) => void;
  style?: ViewStyle;
}

function MermaidWebView({
  request,
  interactive,
  snapshot,
  onLost,
  onRendered,
  onRenderFailed,
  style,
}: MermaidWebViewProps) {
  const webViewRef = useRef<WebView | null>(null);
  const driverRef = useRef<MermaidRuntimeRequestDriver | null>(null);
  driverRef.current ??= new MermaidRuntimeRequestDriver();

  const sendRequest = useCallback(
    (current: MermaidRenderRequest | null) => {
      if (!current || !webViewRef.current) {
        return;
      }
      const message: MermaidRuntimeRenderMessage = {
        type: "render",
        revision: current.revision,
        source: current.source,
        colorScheme: current.colorScheme,
        interactive,
        snapshot,
      };
      const payload = serializeMermaidRuntimeRenderMessage(message);
      webViewRef.current.injectJavaScript(
        `window.__PASEO_MERMAID_RUNTIME_RECEIVE__ && window.__PASEO_MERMAID_RUNTIME_RECEIVE__(${payload}); true;`,
      );
    },
    [interactive, snapshot],
  );

  useEffect(() => {
    sendRequest(driverRef.current?.update(request) ?? null);
  }, [request, sendRequest]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let value: unknown;
      try {
        value = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      const message = parseMermaidRuntimeMessage(value);
      if (!message) {
        return;
      }
      if (message.type === "bridgeReady") {
        sendRequest(driverRef.current?.ready() ?? null);
        return;
      }
      if (message.type === "renderError") {
        onRenderFailed(message.revision);
        sendRequest(driverRef.current?.settled(message.revision, false) ?? null);
        return;
      }
      onRendered(message);
      sendRequest(driverRef.current?.settled(message.revision, true) ?? null);
    },
    [onRenderFailed, onRendered, sendRequest],
  );
  const handleShouldStartLoad = useCallback(
    (load: { url: string }) => load.url === "about:blank" || load.url.startsWith("data:"),
    [],
  );

  return (
    <WebView
      ref={webViewRef}
      source={WEBVIEW_SOURCE}
      originWhitelist={WEBVIEW_ORIGIN_WHITELIST}
      style={[webViewStyles.webView, style]}
      onMessage={handleMessage}
      onRenderProcessGone={onLost}
      onContentProcessDidTerminate={onLost}
      onShouldStartLoadWithRequest={handleShouldStartLoad}
      scrollEnabled={interactive}
      bounces={false}
      scalesPageToFit={interactive}
      setSupportMultipleWindows={false}
      allowsLinkPreview={false}
      javaScriptEnabled
    />
  );
}

const webViewStyles = RNStyleSheet.create({
  webView: { backgroundColor: "transparent" },
  worker: { position: "absolute", left: 0, right: 0, top: 0, height: 240, opacity: 0 },
});

function failPreview(revision: number) {
  previews.finish({ type: "renderError", revision });
}

// One lazy, isolated renderer survives a tab switch. Never mount a WebView per history fence.
export function MermaidPreviewWorker() {
  const request = useSyncExternalStore(previews.subscribe, previews.getRequest);
  const [warm, setWarm] = useState(false);
  const [generation, setGeneration] = useState(0);
  const reset = useCallback(() => {
    setGeneration((n) => n + 1);
    if (request) failPreview(request.revision);
  }, [request]);
  useEffect(() => {
    if (request) {
      setWarm(true);
      const watchdog = setTimeout(reset, 15000);
      return () => clearTimeout(watchdog);
    }
    if (warm) {
      const release = setTimeout(() => setWarm(false), 30000);
      return () => clearTimeout(release);
    }
  }, [request, reset, warm]);
  if (!request && !warm) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={webViewStyles.worker}
    >
      <MermaidWebView
        key={generation}
        request={request}
        snapshot
        interactive={false}
        onRendered={previews.finish}
        onRenderFailed={failPreview}
        onLost={reset}
      />
    </View>
  );
}

interface MermaidDiagramViewerProps {
  code: string;
  colorScheme: "light" | "dark";
  onClose: () => void;
  inheritedStyles: TextStyle;
  textStyle: TextStyle;
}

function MermaidDiagramViewer({
  code,
  colorScheme,
  onClose,
  inheritedStyles,
  textStyle,
}: MermaidDiagramViewerProps) {
  const { t } = useTranslation();
  const [showSource, setShowSource] = useState(false);
  const toggleSource = useCallback(() => setShowSource((current) => !current), []);
  const { request, rendered, renderFailed } = useMermaidRenderModel({
    source: code,
    phase: "complete",
    colorScheme,
  });
  const handleRendered = useCallback(
    (message: {
      revision: number;
      source: string;
      colorScheme: "light" | "dark";
      height: number;
      width: number;
    }) => {
      rendered({
        revision: message.revision,
        source: message.source,
        colorScheme: message.colorScheme,
        dimensions: { height: message.height, width: message.width },
      });
    },
    [rendered],
  );

  const { safeArea } = useViewportSnapshot();
  const webViewStyle = useMemo(
    () => [viewerStyles.webView, { marginTop: safeArea.top, marginBottom: safeArea.bottom }],
    [safeArea.bottom, safeArea.top],
  );
  const actionsStyle = useMemo(
    () => [viewerStyles.actions, { top: safeArea.top + 12 }],
    [safeArea.top],
  );

  return (
    <Modal transparent animationType="fade" statusBarTranslucent visible onRequestClose={onClose}>
      <View style={viewerStyles.backdrop}>
        <View style={webViewStyle}>
          <MermaidWebView
            request={request}
            interactive
            onRendered={handleRendered}
            onRenderFailed={renderFailed}
            style={viewerStyles.runtime}
          />
          {showSource ? (
            <ScrollView
              style={viewerStyles.sourceOverlay}
              contentContainerStyle={viewerStyles.source}
            >
              <HighlightedCodeBlock
                code={code}
                language="mermaid"
                inheritedStyles={inheritedStyles}
                textStyle={textStyle}
              />
            </ScrollView>
          ) : null}
        </View>
        <View style={actionsStyle}>
          <Pressable
            onPress={toggleSource}
            style={viewerStyles.actionButton}
            accessibilityRole="button"
            accessibilityLabel={
              showSource ? t("message.diagram.viewDiagram") : t("message.diagram.viewSource")
            }
            hitSlop={12}
          >
            {showSource ? (
              <ThemedDiagramIcon size={20} uniProps={closeIconColor} />
            ) : (
              <ThemedSourceIcon size={20} uniProps={closeIconColor} />
            )}
          </Pressable>
          <Pressable
            onPress={onClose}
            style={viewerStyles.actionButton}
            accessibilityRole="button"
            accessibilityLabel={t("common.actions.close")}
            hitSlop={12}
          >
            <ThemedCloseIcon size={20} uniProps={closeIconColor} />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const ThemedCloseIcon = withUnistyles(X);
const ThemedSourceIcon = withUnistyles(Code);
const ThemedDiagramIcon = withUnistyles(Workflow);
const closeIconColor = (theme: Theme) => ({ color: theme.colors.foreground });

const viewerStyles = StyleSheet.create((theme) => ({
  backdrop: { flex: 1, backgroundColor: theme.colors.surface0 },
  webView: {
    flex: 1,
  },
  runtime: { flex: 1 },
  sourceOverlay: {
    position: "absolute",
    inset: 0,
    backgroundColor: theme.colors.surface0,
  },
  source: {
    paddingTop: theme.spacing[12],
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  actions: {
    position: "absolute",
    right: theme.spacing[4],
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  actionButton: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
  },
}));

function LiveDiagram({
  code,
  phase,
  inheritedStyles,
  textStyle,
  colorScheme = "dark",
}: MermaidFenceHostImplProps) {
  const { t } = useTranslation();
  const { state, request, rendered, renderFailed } = useMermaidRenderModel({
    source: code,
    phase,
    colorScheme,
  });
  const [hasRuntimeContent, setHasRuntimeContent] = useState(false);
  const handleRendered = useCallback(
    (message: {
      revision: number;
      source: string;
      colorScheme: "light" | "dark";
      height: number;
      width: number;
    }) => {
      setHasRuntimeContent(true);
      rendered({
        revision: message.revision,
        source: message.source,
        colorScheme: message.colorScheme,
        dimensions: { height: message.height, width: message.width },
      });
    },
    [rendered],
  );
  const [viewerOpen, setViewerOpen] = useState(false);
  const openViewer = useCallback(() => setViewerOpen(true), []);
  const closeViewer = useCallback(() => setViewerOpen(false), []);
  const visible = state.visible;
  const canShowDiagram = visible !== null && hasRuntimeContent;
  const previewInnerStyle = useMemo<ViewStyle>(
    () =>
      canShowDiagram && visible ? getDiagramPreviewStyle(visible) : previewStyles.measuringInner,
    [canShowDiagram, visible],
  );

  return (
    <>
      {!canShowDiagram ? (
        <HighlightedCodeBlock
          code={code}
          language="mermaid"
          inheritedStyles={inheritedStyles}
          textStyle={textStyle}
        />
      ) : null}
      <Pressable
        onPress={openViewer}
        disabled={!canShowDiagram}
        accessibilityRole={canShowDiagram ? "imagebutton" : undefined}
        accessibilityLabel={t("message.diagram.diagram")}
        style={canShowDiagram ? previewStyles.preview : previewStyles.measuring}
      >
        <View style={previewInnerStyle} pointerEvents="none">
          <MermaidWebView
            request={request}
            interactive={false}
            onRendered={handleRendered}
            onRenderFailed={renderFailed}
          />
        </View>
      </Pressable>
      {viewerOpen && canShowDiagram && visible ? (
        <MermaidDiagramViewer
          code={visible.source}
          colorScheme={visible.colorScheme}
          onClose={closeViewer}
          inheritedStyles={inheritedStyles}
          textStyle={textStyle}
        />
      ) : null}
    </>
  );
}

const previewStyles = RNStyleSheet.create({
  measuring: {
    position: "absolute",
    left: 0,
    right: 0,
    opacity: 0,
    pointerEvents: "none",
  },
  measuringInner: { height: 240 },
  loading: { height: 200, width: "100%", alignItems: "center", justifyContent: "center" },
  preview: { overflow: "hidden", alignItems: "center" },
});

function CompletedDiagram(props: MermaidFenceHostImplProps) {
  const { code, colorScheme = "dark", inheritedStyles, textStyle } = props;
  const { t } = useTranslation();
  const ref = useRef<View>(null);
  const [result, setResult] = useState<DiagramPreview | "unsupported" | "invalid" | undefined>(() =>
    previews.read(previewKey(code, colorScheme)),
  );
  const [viewerOpen, setViewerOpen] = useState(false);
  const openViewer = useCallback(() => setViewerOpen(true), []);
  const closeViewer = useCallback(() => setViewerOpen(false), []);
  const onImageError = useCallback(() => setResult("unsupported"), []);
  const imageSource = useMemo(
    () => (typeof result === "object" ? { uri: result.uri } : undefined),
    [result],
  );
  useEffect(() => {
    const pending = previews.enqueue(code, colorScheme, setResult);
    if (!pending) return;
    let start: number | undefined;
    const frame = requestAnimationFrame(() => {
      ref.current?.measureInWindow((_x, y, _width, height) => {
        const screen = Dimensions.get("window").height;
        const distance = Math.max(0, -y - height, y - screen);
        pending.prioritize(1 / (distance + 1));
      });
      start = requestAnimationFrame(previews.startNext);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (start !== undefined) cancelAnimationFrame(start);
      pending.cancel();
    };
  }, [code, colorScheme]);
  if (result === "unsupported") return <LiveDiagram {...props} />;
  if (result === "invalid") {
    return (
      <HighlightedCodeBlock
        code={code}
        language="mermaid"
        inheritedStyles={inheritedStyles}
        textStyle={textStyle}
      />
    );
  }
  return (
    <>
      <Pressable
        ref={ref}
        accessibilityRole="imagebutton"
        accessibilityLabel={t("message.diagram.diagram")}
        onPress={openViewer}
        style={result ? getDiagramPreviewStyle(result) : previewStyles.loading}
      >
        {result ? (
          <Image
            source={imageSource}
            style={RNStyleSheet.absoluteFill}
            resizeMode="contain"
            fadeDuration={0}
            onError={onImageError}
          />
        ) : (
          <ActivityIndicator />
        )}
      </Pressable>
      {viewerOpen ? (
        <MermaidDiagramViewer
          code={code}
          colorScheme={colorScheme}
          onClose={closeViewer}
          inheritedStyles={inheritedStyles}
          textStyle={textStyle}
        />
      ) : null}
    </>
  );
}

function MermaidFenceHostImpl(props: MermaidFenceHostImplProps) {
  if (props.phase !== "complete") return <LiveDiagram {...props} />;
  if (containsUnsafeMermaidSource(props.code)) {
    return (
      <HighlightedCodeBlock
        code={props.code}
        language="mermaid"
        inheritedStyles={props.inheritedStyles}
        textStyle={props.textStyle}
      />
    );
  }
  return <CompletedDiagram key={previewKey(props.code, props.colorScheme ?? "dark")} {...props} />;
}

const mapColorScheme = (theme: Theme) => ({ colorScheme: theme.colorScheme });
const ThemedMermaidFenceHost = withUnistyles(MermaidFenceHostImpl);

export function MermaidFenceHost(props: MarkdownFenceRendererProps) {
  return <ThemedMermaidFenceHost {...props} uniProps={mapColorScheme} />;
}
