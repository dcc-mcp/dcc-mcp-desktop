import { describe, expect, it } from 'vitest';
import { CueMeshClient } from './cuemeshClient';

describe('CueMeshClient endpoint ownership', () => {
  it('preserves the local Studio Bridge when CueMesh changes endpoint', () => {
    const client = new CueMeshClient(
      'http://127.0.0.1:7474',
      'http://127.0.0.1:17475',
    );

    client.setEndpoint('http://127.0.0.1:7474');

    expect(client.getBaseUrl()).toBe('http://127.0.0.1:7474');
    expect(client.getStudioBridgeUrl()).toBe('http://127.0.0.1:17475');
  });

  it('moves the bridge with the endpoint when both initially share one origin', () => {
    const client = new CueMeshClient(
      'http://127.0.0.1:7474',
      'http://127.0.0.1:7474',
    );

    client.setEndpoint('http://127.0.0.1:19787');

    expect(client.getBaseUrl()).toBe('http://127.0.0.1:19787');
    expect(client.getStudioBridgeUrl()).toBe('http://127.0.0.1:19787');
  });

  it('accepts an explicit bridge origin without changing the session origin', () => {
    const client = new CueMeshClient();

    client.setEndpoint('http://127.0.0.1:7474', undefined, 'http://127.0.0.1:17475/');

    expect(client.getBaseUrl()).toBe('http://127.0.0.1:7474');
    expect(client.getStudioBridgeUrl()).toBe('http://127.0.0.1:17475');
  });
});
