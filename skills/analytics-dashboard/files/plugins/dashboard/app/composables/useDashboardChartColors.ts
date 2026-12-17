import { useColorMode } from "#imports";
import { shallowRef, watch, type Ref } from "vue";

export function useDashboardChartColors(element: Ref<HTMLElement | null>) {
  const mode = useColorMode();
  const colors = shallowRef<{
    palette: [string, string, ...string[]];
    ink: string;
    paper: string;
  }>();

  watch(
    [element, () => mode.value],
    ([container]) => {
      if (!container) return;
      const styles = getComputedStyle(container);
      const read = (name: string) =>
        styles.getPropertyValue(`--${name}`).trim();
      const first = read("chart-1");
      const second = read("chart-2");
      colors.value = {
        palette: [
          first,
          second,
          ...[3, 4, 5, 6].map((index) => read(`chart-${index}`)),
        ],
        ink: read("ink").split(/\s+/).join(","),
        paper: read("paper").split(/\s+/).join(","),
      };
    },
    { flush: "post" },
  );

  return colors;
}
