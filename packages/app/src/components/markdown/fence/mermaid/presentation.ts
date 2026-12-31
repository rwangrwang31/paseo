import type { ViewStyle } from "react-native";
import type { DiagramDimensions } from "./render-model";

// Let tall diagrams extend the message. Fit the column width without upscaling small diagrams.
export function getDiagramPreviewStyle({ width, height }: DiagramDimensions): ViewStyle {
  return {
    width: "100%",
    aspectRatio: Math.max(width, 1) / Math.max(height, 1),
    maxHeight: Math.max(height, 1),
  };
}
