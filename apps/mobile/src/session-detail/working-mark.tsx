import { useCallback } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  useAnimatedProps,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { useThemeColors } from "@/theme";

const AnimatedPath = Animated.createAnimatedComponent(Path);
const BODY_LENGTH = 15.11;
const GUST_LENGTH = 21.91;

export function WorkingMark() {
  const colors = useThemeColors();
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  const attach = useCallback(
    (node: unknown) => {
      if (!node || reduced) return;
      progress.value = withRepeat(
        withTiming(1, { duration: 1600, easing: Easing.linear }),
        -1,
      );
      return () => cancelAnimation(progress);
    },
    [progress, reduced],
  );
  const bodyProps = useAnimatedProps(() => ({
    opacity: reduced || progress.value < 0.84 ? 1 : 0,
    strokeDashoffset: reduced
      ? 0
      : interpolate(
          progress.value,
          [0, 0.22, 0.7, 0.84, 1],
          [BODY_LENGTH, 0, 0, -BODY_LENGTH, -BODY_LENGTH],
        ),
  }));
  const gustProps = useAnimatedProps(() => ({
    opacity: reduced || progress.value > 0.22 ? 1 : 0,
    strokeDashoffset: reduced
      ? 0
      : interpolate(
          progress.value,
          [0, 0.22, 0.5, 0.8, 1],
          [GUST_LENGTH, GUST_LENGTH, 0, 0, -GUST_LENGTH],
        ),
  }));
  return (
    <View ref={attach} accessible={false}>
      <Svg
        width={20}
        height={20}
        viewBox="0 0 24 24"
        fill="none"
        stroke={colors.brandMark}
        strokeWidth={2.1}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <AnimatedPath
          d="M5.67 10.67C4.54 14.09 4.92 16.74 7 16.74C9.28 16.74 10.8 14.09 11.75 11.05"
          strokeDasharray={[BODY_LENGTH, BODY_LENGTH]}
          animatedProps={bodyProps}
        />
        <AnimatedPath
          d="M11.75 11.05C10.61 14.47 10.99 16.74 13.26 16.74C16.3 16.74 18.96 13.33 18.96 10.48C18.96 8.39 17.44 7.26 15.16 7.26"
          strokeDasharray={[GUST_LENGTH, GUST_LENGTH]}
          animatedProps={gustProps}
        />
      </Svg>
    </View>
  );
}
