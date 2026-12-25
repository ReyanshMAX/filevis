/** Development only: handles for the runtime checks in scripts/journey.js. */
import { adapter } from './adapters';
import { commandBus } from './input/command-bus';
import * as rig from './scene/camera-rig';
import { positionsMap } from './scene/positions-map';
import * as searchIndex from './state/search-index';
import { useAtlasStore } from './state/store';

Object.assign(window, { __atlas: { adapter, commandBus, rig, positionsMap, searchIndex, store: useAtlasStore } });
