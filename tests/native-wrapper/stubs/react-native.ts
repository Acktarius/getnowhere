/** Minimal Vitest stub — real RN uses Flow and fails to parse under Vite. */
export const Platform = {
  OS: "android" as string,
};

export const Linking = {
  openURL: async (_url: string): Promise<void> => undefined,
};
