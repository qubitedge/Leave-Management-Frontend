import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ConfigProvider, App as AntdApp } from 'antd';
import { StyleProvider } from '@ant-design/cssinjs';
import MainLayout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import AuthorityDashboard from './pages/AuthorityDashboard';
import Users from './pages/Users';
import AddUser from './pages/AddUser';
import ResetPassword from './pages/ResetPassword';

function App() {
  return (
    // `layer` lets Tailwind classes win over Ant Design's own styles. Order is set in index.css.
    <StyleProvider layer>
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: '#2563eb',
          fontFamily: 'var(--font-jakarta)',
        },
      }}
    >
      <AntdApp>
        <Router>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            
            <Route path="/" element={<MainLayout />}>
              <Route index element={<Dashboard />} />
              <Route path="requests" element={<AuthorityDashboard embedded />} />
              <Route path="users" element={<Users />} />
              <Route path="add-user" element={<AddUser />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </AntdApp>
    </ConfigProvider>
    </StyleProvider>
  );
}

export default App;