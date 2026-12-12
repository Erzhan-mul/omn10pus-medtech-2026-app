import React, { createContext, forwardRef, useContext, type ReactNode } from 'react';
import { StyleSheet, Text as NativeText, TextInput as NativeTextInput, type TextProps, type TextInputProps, type TextStyle, type StyleProp } from 'react-native';
import { useFonts } from 'expo-font';
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';

const fonts = { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold };
const Ready = createContext(false);

export function TypographyProvider({ children }: { children: ReactNode }) {
  const [loaded] = useFonts(fonts);
  // Present a usable system-font screen even during loading or after an asset error.
  return <Ready.Provider value={loaded}>{children}</Ready.Provider>;
}

function useInter(style: StyleProp<TextStyle>): TextStyle | undefined {
  const ready = useContext(Ready);
  const declared = StyleSheet.flatten(style);
  if (!ready || !declared || (!declared.fontWeight && !declared.fontSize)) return undefined;
  const w = declared.fontWeight;
  const family = w === 'bold' || Number(w) >= 700 ? 'Inter_700Bold'
    : Number(w) >= 600 ? 'Inter_600SemiBold' : Number(w) >= 500 ? 'Inter_500Medium' : 'Inter_400Regular';
  return { fontFamily: family, fontWeight: 'normal' };
}

export const Text = forwardRef<React.ComponentRef<typeof NativeText>, TextProps>(function Text({ style, ...props }, ref) {
  const font = useInter(style);
  return <NativeText {...props} ref={ref} style={[style, font]} />;
});

export const TextInput = forwardRef<React.ComponentRef<typeof NativeTextInput>, TextInputProps>(function TextInput({ style, ...props }, ref) {
  const font = useInter(style);
  return <NativeTextInput {...props} ref={ref} style={[style, font]} />;
});
