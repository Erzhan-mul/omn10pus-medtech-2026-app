import { registerRootComponent } from 'expo';
import { createElement } from 'react';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import App from './App';

function Root() {
  return createElement(SafeAreaProvider, { initialMetrics: initialWindowMetrics }, createElement(App));
}

registerRootComponent(Root);
