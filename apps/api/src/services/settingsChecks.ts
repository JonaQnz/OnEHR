import { t } from 'core';
import axios from 'axios';
import { getActiveEhrbaseConnection, getConfig } from './configService';
import { getEhrbaseRequestConfig } from './ehrbaseConnectionPlugins';
import { loadMappingCatalog } from './mappingCatalogService';
import { getPatientCreationConfiguration } from './patientService';
import { terminologyProviderRegistry } from './terminologyProviderRegistry';

const limits = { timeout: 8000, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024 };
const result = (state: 'ok' | 'warning' | 'error', message: string) => ({ state, message });

// Probe only persisted targets. Do not send records, prompts or raw upstream errors.
export async function checkSetting(service: string) {
  try {
    if (service === 'terminology') {
      const provider = terminologyProviderRegistry.get('hapi-terminology');
      if (!provider?.manage) return result('warning', t('HAPI-Plugin nicht aktiv'));
      const lists = await provider.manage.listTerminologies();
      if (lists.length === 1) return result('ok', t('Erreichbar · 1 eigener Katalog'));
      return lists.length ? result('ok', t('Erreichbar · {count} eigene Kataloge', { count: lists.length }))
        : result('warning', t('Erreichbar · keine eigenen Kataloge'));
    }
    if (service === 'ehrbase') {
      const { ehrbaseUrl, headers, auth } = await getEhrbaseRequestConfig();
      const { data } = await axios.get(`${ehrbaseUrl}/definition/template/adl1.4`, { ...limits, headers, auth });
      return Array.isArray(data) ? result('ok', t('Verbunden · {count} {value}', { count: data.length, value: data.length === 1 ? 'Template' : 'Templates' })) : result('error', t('Ungültige Template-Antwort'));
    }
    if (service === 'fhir') {
      const connection = getActiveEhrbaseConnection();
      const creation = getPatientCreationConfiguration();
      if (creation.mode !== 'fhir') return result('warning', t('Patientenanlage über EHRbase'));
      if (!creation.configured) return result('warning', creation.error || t('FHIR-Konfiguration unvollständig'));
      const { headers } = await getEhrbaseRequestConfig(connection);
      const { data } = await axios.get(connection.fhirBaseUrl!.replace(/\/+$/, '') + '/fhir/R4/metadata', { ...limits, headers });
      return data?.resourceType === 'CapabilityStatement' ? result('ok', t('FHIR-Metadaten erreichbar')) : result('error', t('Ungültige FHIR-Antwort'));
    }
    if (service === 'mapping') {
      const { mappings, unavailable } = await loadMappingCatalog({ refresh: true });
      return unavailable ? result(unavailable.code === 'not-configured' ? 'warning' : 'error', unavailable.message)
        : result('ok', t('Erreichbar · {count} {value}', { count: mappings.length, value: mappings.length === 1 ? 'Mapping' : 'Mappings' }));
    }
    if (service === 'ai') {
      const { scriptAiBaseUrl, scriptAiModel, scriptAiApiKey } = getConfig();
      if (!scriptAiBaseUrl || !scriptAiModel) return result('warning', t('URL oder Modell fehlt'));
      const { data } = await axios.get(scriptAiBaseUrl.replace(/\/+$/, '') + '/models', {
        ...limits, headers: scriptAiApiKey ? { Authorization: 'Bearer ' + scriptAiApiKey } : {},
      });
      return Array.isArray(data?.data) && data.data.some((model: { id?: string }) => model.id === scriptAiModel)
        ? result('ok', t('Modell verfügbar')) : result('warning', t('Modell nicht in der Modellliste gefunden'));
    }
  } catch (error) {
    const status = axios.isAxiosError(error) && error.response?.status;
    return result('error', status ? t('Prüfung fehlgeschlagen · HTTP {status}', { status }) : t('Prüfung fehlgeschlagen. Verbindung und Zugang prüfen.'));
  }
}
