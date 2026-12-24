import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@lobehub/ui';
import * as motion from 'motion/react-m';
import '@lobehub/ui/global.css';
import '@lobehub/ui/theme.css';
import '@lobehub/ui/css/Button.css';
import './styles/tokens.css';
import ExternalGatewayApp from './windows/external/ExternalGatewayApp';

document.documentElement.dataset.theme = 'dark';

createRoot(document.getElementById('root')!).render(
  <ConfigProvider motion={motion} locale="zh-CN" enableCustomFonts={false}>
    <ExternalGatewayApp />
  </ConfigProvider>,
);
