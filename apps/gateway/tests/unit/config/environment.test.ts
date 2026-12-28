/**
 * Environment Configuration Unit Tests
 * 
 * Test environment configuration loading, validation, and tenant overrides.
 */

import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../../src/config';
import { loadEnvironmentConfig, validateEnvironment, getTenantConfig } from '@/config/environment';
import type { Bindings } from '@/types/bindings';
import { makeTestEnv } from '../../helpers/env';

describe('Environment Configuration', () => {
  it('normalizes the dashboard address and uses a local fallback only in development', () => {
    const settings = { DATABASE_URL: 'postgres://localhost/test', JWT_SECRET: 'test-only' };
    expect(loadConfig({ ...settings, BETTER_AUTH_URL: '  ' }).BETTER_AUTH_URL)
      .toBe('http://localhost:3000');
    expect(loadConfig({ ...settings, BETTER_AUTH_URL: '  https://dashboard.example.com ' }).BETTER_AUTH_URL)
      .toBe('https://dashboard.example.com');
  });

  it.each([undefined, '  ', 'http://localhost:3000', 'http://dashboard.example.com'])(
    'requires a public HTTPS dashboard URL in production (%s)', dashboardUrl => {
      expect(() => loadConfig({
        ENVIRONMENT: 'production',
        DATABASE_URL: 'postgres://localhost/test',
        JWT_SECRET: 'test-only-production-length-signing-key',
        ADMIN_TOKEN: 'test-only',
        BETTER_AUTH_URL: dashboardUrl,
      })).toThrow('Invalid configuration');
    }
  );

  it.each(['invalid', 'http://outside.example.com', 'https://user:secret@dashboard.example.com'])(
    'rejects an invalid dashboard origin on startup (%s)', dashboardUrl => {
      expect(() => loadConfig({
        DATABASE_URL: 'postgres://localhost/test',
        JWT_SECRET: 'test-only',
        BETTER_AUTH_URL: dashboardUrl,
      })).toThrow('Invalid configuration');
    }
  );

  describe('loadEnvironmentConfig', () => {
    it('should load configuration with default values', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: 'http://localhost:3000,https://example.com' });
      
      const config = loadEnvironmentConfig(mockEnv);
      
      expect(config.environment).toBe('development');
      expect(config.jwtIssuer).toBe('https://test.oauth-mcp-gateway.com');
      expect(config.corsOrigins).toEqual(['http://localhost:3000', 'https://example.com']);
      expect(config.security.requirePKCE).toBe(true);
      expect(config.features.dynamicClientRegistration).toBe(true);
    });
    
    it('should handle production environment settings', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'production', JWT_ISSUER: 'https://oauth-mcp-gateway.com', CORS_ORIGINS: 'https://claude.ai,https://chatgpt.com' });
      
      const config = loadEnvironmentConfig(mockEnv);
      
      expect(config.environment).toBe('production');
      expect(config.security.requireMFA).toBe(true);
      expect(config.audit.retentionDays).toBe(2555); // 7 years
      expect(config.defaultRateLimit.requestsPerMinute).toBe(1000);
    });
    
    it('should parse CORS origins correctly', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: 'http://localhost:3000, https://example.com , https://test.com' });
      
      const config = loadEnvironmentConfig(mockEnv);
      
      expect(config.corsOrigins).toEqual([
        'http://localhost:3000',
        'https://example.com',
        'https://test.com'
      ]);
    });
    
    it('should use default CORS origins when not provided', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: '' });
      
      const config = loadEnvironmentConfig(mockEnv);
      
      expect(config.corsOrigins).toEqual(['http://localhost:3000']);
    });
  });
  
  describe('validateEnvironment', () => {
    it('should pass validation with required variables', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: 'http://localhost:3000' });
      
      expect(() => validateEnvironment(mockEnv)).not.toThrow();
    });
    
    it('should throw error for missing JWT_ISSUER', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', CORS_ORIGINS: 'http://localhost:3000' });
      mockEnv.JWT_ISSUER = '';

      expect(() => validateEnvironment(mockEnv)).toThrow('Missing required environment variables: JWT_ISSUER');
    });
    
    it('should throw error for invalid JWT_ISSUER URL', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'not-a-valid-url', CORS_ORIGINS: 'http://localhost:3000' });
      
      expect(() => validateEnvironment(mockEnv)).toThrow('JWT_ISSUER must be a valid URL');
    });
  });
  
  describe('getTenantConfig', () => {
    it('should return base config when no overrides provided', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: 'http://localhost:3000' });
      
      const baseConfig = loadEnvironmentConfig(mockEnv);
      const tenantConfig = getTenantConfig(baseConfig);
      
      expect(tenantConfig).toEqual(baseConfig);
    });
    
    it('should apply tenant overrides correctly', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: 'http://localhost:3000' });
      
      const baseConfig = loadEnvironmentConfig(mockEnv);
      const overrides = {
        defaultRateLimit: {
          requestsPerMinute: 500,
          requestsPerHour: 5000,
          requestsPerDay: baseConfig.defaultRateLimit.requestsPerDay,
          burstLimit: baseConfig.defaultRateLimit.burstLimit
        },
        security: {
          ...baseConfig.security,
          maxConcurrentSessions: 5
        }
      };
      
      const tenantConfig = getTenantConfig(baseConfig, overrides);
      
      expect(tenantConfig.defaultRateLimit.requestsPerMinute).toBe(500);
      expect(tenantConfig.defaultRateLimit.requestsPerHour).toBe(5000);
      expect(tenantConfig.defaultRateLimit.requestsPerDay).toBe(baseConfig.defaultRateLimit.requestsPerDay); // Unchanged
      expect(tenantConfig.security.maxConcurrentSessions).toBe(5);
      expect(tenantConfig.security.requirePKCE).toBe(baseConfig.security.requirePKCE); // Unchanged
    });
    
    it('should merge nested configuration objects', () => {
      const mockEnv: Bindings = makeTestEnv({ ENVIRONMENT: 'development', JWT_ISSUER: 'https://test.oauth-mcp-gateway.com', CORS_ORIGINS: 'http://localhost:3000' });
      
      const baseConfig = loadEnvironmentConfig(mockEnv);
      const overrides = {
        features: {
          ...baseConfig.features,
          dynamicClientRegistration: false,
          resourceIndicators: false
        }
      };
      
      const tenantConfig = getTenantConfig(baseConfig, overrides);
      
      expect(tenantConfig.features.dynamicClientRegistration).toBe(false);
      expect(tenantConfig.features.resourceIndicators).toBe(false);
      expect(tenantConfig.features.introspectionEndpoint).toBe(baseConfig.features.introspectionEndpoint); // Unchanged
    });
  });
});
