import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from './theme';

export function PressMotion({ children, contentStyle, selected, ...rest }: Omit<PressableProps, 'children'> & {
  children: React.ReactNode; contentStyle?: StyleProp<ViewStyle>; selected?: boolean;
}) {
  const { reduceMotion } = useTheme();
  const [held, setHeld] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;
  const prev = useRef(selected);
  useEffect(() => {
    const changed = selected && prev.current === false;
    prev.current = selected;
    scale.stopAnimation();
    if (reduceMotion || rest.disabled) { scale.setValue(1); return; }
    if (changed && !held) scale.setValue(0.96);
    const motion = Animated.timing(scale, {
      toValue: held ? 0.95 : 1, duration: held ? 85 : 165,
      easing: held ? Easing.out(Easing.quad) : Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web',
    });
    motion.start();
    return () => motion.stop();
  }, [held, reduceMotion, scale, selected, rest.disabled]);
  return <Pressable {...rest} onPressIn={e => { setHeld(true); rest.onPressIn?.(e); }}
    onPressOut={e => { setHeld(false); rest.onPressOut?.(e); }}>
    <Animated.View testID={rest.testID ? rest.testID + '-motion' : undefined}
      style={[contentStyle, { transform: [{ scale }] }]}>{children}</Animated.View>
  </Pressable>;
}
