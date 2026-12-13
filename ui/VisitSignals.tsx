import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import { useTheme } from './theme';

const native = Platform.OS !== 'web';
const motion = (channel: Animated.Value, toValue: number, duration: number) =>
  Animated.timing(channel, { toValue, duration, easing: Easing.out(Easing.cubic), useNativeDriver: native });

export function ReceiptSignal({ id, played }: { id: string; played: Set<string> }) {
  const { palette: p, reduceMotion } = useTheme();
  const icon = useRef(new Animated.Value(0)).current;
  const rings = useRef([new Animated.Value(0), new Animated.Value(0), new Animated.Value(0)]).current;
  useEffect(() => {
    rings.forEach(v => v.setValue(0));
    if (reduceMotion || played.has(id)) {
      played.add(id);
      icon.setValue(1);
      return;
    }
    icon.setValue(0);
    let run: Animated.CompositeAnimation | undefined;
    const timer = setTimeout(() => {
      if (played.has(id)) { icon.setValue(1); return; }
      played.add(id);
      run = Animated.parallel([
        motion(icon, 1, 150),
        Animated.stagger(228, rings.map(v => motion(v, 1, 325))),
      ]);
      run.start();
    }, 245);
    return () => { clearTimeout(timer); run?.stop(); };
  }, [icon, id, played, reduceMotion, rings]);

  return <View testID="receipt-signal" accessible={false} accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" pointerEvents="none" style={s.receiptSpot}>
    {!reduceMotion && rings.map((v, i) => <Animated.View key={i} testID={'receipt-wave-' + i}
      style={[s.ring, { borderColor: p.success,
        opacity: v.interpolate({ inputRange:[0,.43,1],outputRange:[0,.92,0] }),
        transform:[{scale:v.interpolate({ inputRange:[0,1],outputRange:[.82,1.92] })}],
      }]} />)}
    <Animated.View testID="receipt-tick" style={[s.seal, {backgroundColor:p.filledSuccess, opacity:reduceMotion ? 1 : icon}]}>
      <View style={[s.tick, {borderColor:p.onFill}]} />
    </Animated.View>
  </View>;
}

export function StageSignal({ pulse = false, delay = 190 }: { pulse?: boolean; delay?: number }) {
  const { dark, reduceMotion } = useTheme();
  const glow = useRef(new Animated.Value(.24)).current;
  const started = useRef(false);
  useEffect(() => {
    if (!pulse || reduceMotion || started.current) { glow.setValue(.24); return; }
    let run: Animated.CompositeAnimation | undefined;
    glow.setValue(.12);
    const timer = setTimeout(() => {
      started.current = true;
      run = Animated.sequence([motion(glow, .67, 310), motion(glow, .24, 540)]);
      run.start();
    }, delay);
    return () => { clearTimeout(timer); run?.stop(); };
  }, [delay, glow, pulse, reduceMotion]);
  const color = dark ? '#CAA5FF' : '#7951B2';
  return <View testID="visit-current-point" accessible={false} accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" pointerEvents="none" style={s.stageSpot}>
    <Animated.View testID="visit-current-halo"
      style={[s.halo, { opacity: reduceMotion ? .24 : glow, backgroundColor: dark ? '#BF96F6' : '#B490E7' }]} />
    <View style={[s.stageDot, { borderColor: color, backgroundColor: dark ? '#312647' : '#F5EDFF' }]}>
      <View style={[s.stagePin, { backgroundColor: color }]} />
    </View>
  </View>;
}

const s = StyleSheet.create({
  receiptSpot: { position:'relative', width:22, height:22, marginTop:1, alignItems:'center', justifyContent:'center' },
  seal:{ width:22,height:22,borderRadius:11,alignItems:'center',justifyContent:'center' },
  tick:{ width:10,height:6,marginTop:-2,borderLeftWidth:2,borderBottomWidth:2,transform:[{rotate:'-45deg'}] },
  ring:{ position:'absolute',width:25,height:25,borderRadius:13,borderWidth:1.55 },
  stageSpot:{ width:16,height:16,marginTop:2,position:'relative',alignItems:'center',justifyContent:'center' },
  halo:{ position:'absolute',width:22,height:22,borderRadius:12 },
  stageDot:{ width:16,height:16,borderWidth:1.5,borderRadius:8,alignItems:'center',justifyContent:'center' },
  stagePin:{ width:6,height:6,borderRadius:3 },
});
