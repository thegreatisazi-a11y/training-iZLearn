import express from 'express';
import request from 'supertest';
import { render } from '../controllers/printDocument.controller';
import { errorHandler } from '../middlewares/errorHandler.middleware';
import { getTemplateForPrint } from '../services/jobDescription.service';
import { renderPdfFromHtml } from '../utils/pdfGenerator';

jest.mock('../services/jobDescription.service', () => ({ getTemplateForPrint: jest.fn() }));
jest.mock('../services/user.service', () => ({}));
jest.mock('../services/trainingTopic.service', () => ({}));
jest.mock('../services/bundle.service', () => ({}));
jest.mock('../services/role.service', () => ({}));
jest.mock('../services/tni.service', () => ({}));
jest.mock('../services/cv.service', () => ({}));
jest.mock('../services/assessment.service', () => ({}));
jest.mock('../services/permissionTable.service', () => ({ TABLE_PERMISSIONS: {}, buildPermissionTable: jest.fn() }), { virtual: true });
jest.mock('../services/systemConfig.service', () => ({ getOrgInfo: jest.fn(async () => ({ name: 'Test company', timezone: 'UTC' })) }));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
jest.mock('../config/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }));
jest.mock('../utils/pdfGenerator', () => ({ renderPdfFromHtml: jest.fn(async () => Buffer.from('%PDF-test')) }));

let permissions: any;
const app = express();
app.use((req, _res, next) => { req.user = { id: 'viewer', fullName: 'Viewer', employeeId: 'E1', permissions, roleNames: ['Viewer'] } as any; next(); });
app.get('/print/:docType', render); app.use(errorHandler);
beforeEach(() => {
  jest.clearAllMocks(); permissions = { jobDescription: { view: true, print: true, export: true } };
  jest.mocked(getTemplateForPrint).mockResolvedValue({ id: 'template', version: 1, title: 'Original master', content: '<p>Original responsibilities</p>', departmentName: 'QA', functionalRoleName: 'Operator' } as never);
});

it('renders the selected stored template version as unassigned, without employee acknowledgement fields', async () => {
  const response = await request(app).get('/print/jd-template?id=template&version=1');
  expect(response.status).toBe(200);
  expect(getTemplateForPrint).toHaveBeenCalledWith('template', 1, expect.objectContaining({ id: 'viewer' }));
  const generated = jest.mocked(renderPdfFromHtml).mock.calls[0][0];
  expect(generated).toContain('JD Template — Unassigned');
  expect(generated).toContain('Original responsibilities'); expect(generated).toContain('v1');
  expect(generated).not.toContain('Acknowledged'); expect(generated).not.toContain('Employee Name');
});

it('enforces Print separately from Export PDF', async () => {
  permissions.jobDescription.print = false;
  expect((await request(app).get('/print/jd-template?id=template')).status).toBe(403);
  expect(getTemplateForPrint).not.toHaveBeenCalled();
  permissions.jobDescription.print = true; permissions.jobDescription.export = false;
  expect((await request(app).get('/print/jd-template-export?id=template&download=true')).status).toBe(403);
  expect(getTemplateForPrint).not.toHaveBeenCalled();
});

it('exports the selected template version through the PDF export document type', async () => {
  const response = await request(app).get('/print/jd-template-export?id=template&version=1&download=true');
  expect(response.status).toBe(200); expect(response.headers['content-disposition']).toContain('attachment');
  expect(getTemplateForPrint).toHaveBeenCalledWith('template', 1, expect.objectContaining({ id: 'viewer' }));
});
