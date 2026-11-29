export const SERVER_NAME = 'mywhoosh-mcp-server';
export const APP_VERSION = '1.0.0';
export const USER_AGENT = `${SERVER_NAME}/${APP_VERSION}`;

export const BASE_URLS = {
  MAIN: 'https://services.mywhoosh.com/http-service/v1',
  PUBLIC: 'https://services.mywhoosh.com',
  COACHING: 'https://coaching.mywhoosh.com/api/v2',
  SERVICE14: 'https://service14.mywhoosh.com/v1',
  SERVICE14_V2: 'https://service14.mywhoosh.com/v2',
  SERVICE20: 'https://service20.mywhoosh.com',
  SERVICE26: 'https://service26.mywhoosh.com/http-service/v1',
  DATA_RECOVERY: 'https://data-recovery.mywhoosh.com',
} as const;
