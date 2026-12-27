-- T-024: what each digital employee works with. An executive role owns its tools: using one is that role's
-- work, and a role that is switched off takes them away. For the other roles they say what to reach for.
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["list_tasks","create_task","update_task","create_reminder"]')) WHERE name = 'executive_assistant';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["save_memory","correct_memory","record_gap"]')) WHERE name = 'knowledge_manager';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["current_document"]'), '$.skills', json('["pdf"]')) WHERE name = 'document_controller';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["register_project","set_project_state","list_projects"]')) WHERE name = 'project_manager';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["review_work"]')) WHERE name = 'operations_manager';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["check_coordination"]')) WHERE name = 'coordination_officer';

UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["search_documents","read_document","search_memory","calculate"]'), '$.skills', json('["xlsx","pdf"]')) WHERE department IN ('engineering', 'commercial');
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["current_document","search_documents","read_document","calculate","start_heavy_job"]'), '$.skills', json('["company_docs","xlsx"]')) WHERE name = 'quotation_specialist';
UPDATE roles_registry SET definition = json_set(definition, '$.skills', json('["docx","pdf"]')) WHERE name = 'contract_reviewer';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["search_memory","search_documents","start_heavy_job"]')) WHERE department IN ('research', 'creative');
UPDATE roles_registry SET definition = json_set(definition, '$.skills', json('["pptx"]')) WHERE name = 'presentation_specialist';
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["search_memory","search_documents","read_document"]')) WHERE department = 'governance';
