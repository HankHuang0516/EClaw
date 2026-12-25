// Native module that api.ts imports; plain Node cannot load it.
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '0.0.0' } } }));
