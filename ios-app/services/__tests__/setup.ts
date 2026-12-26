// Native modules the services import; plain Node cannot load them.
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '0.0.0' } } }));
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID() }));
