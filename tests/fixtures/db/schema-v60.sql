CREATE TABLE workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_paths TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_opened_at TEXT NOT NULL,
      sort_order REAL NOT NULL DEFAULT 0
    );
CREATE TABLE workspace_worktree_environments (
      workspace_id TEXT PRIMARY KEY,
      setup_script TEXT NOT NULL DEFAULT '',
      cleanup_script TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      proposed_setup_script TEXT,
      proposed_cleanup_script TEXT,
      proposed_rationale TEXT,
      proposed_at TEXT,
      actions_json TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    );
CREATE TABLE pending_settings_changes (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      title TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      session_kind TEXT NOT NULL DEFAULT 'main',
      parent_session_id TEXT,
      parent_tool_call_id TEXT,
      status TEXT NOT NULL,
      write_mode TEXT NOT NULL,
      session_mode_id TEXT,
      permission_mode TEXT,
      agent_role_id TEXT,
      provider_snapshot_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_message_at TEXT,
      archived_at TEXT,
      pinned_at TEXT,
      worktree_path TEXT,
      peer_inbound TEXT NOT NULL DEFAULT 'deliver',
      timeline_seq INTEGER NOT NULL DEFAULT 0,
      imported_provider_session_id TEXT,
      imported_at TEXT, change_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      kind TEXT,
      content TEXT NOT NULL,
      attachments_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      origin_json TEXT,
      seq INTEGER,
      run_id TEXT REFERENCES runs(id) ON DELETE SET NULL, change_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE runs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      trigger_message_id TEXT NOT NULL,
      status TEXT NOT NULL
        CHECK (status IN ('running', 'completed', 'cancelled', 'failed', 'interrupted')),
      error TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      agent_type TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (trigger_message_id) REFERENCES messages(id) ON DELETE CASCADE
    );
CREATE TABLE session_attention (
      session_id TEXT PRIMARY KEY,
      last_visited_at TEXT,
      latest_result_at TEXT,
      result_disposition TEXT NOT NULL DEFAULT 'automatic'
        CHECK (result_disposition IN ('automatic', 'unread', 'settled')),
      activity_kind TEXT CHECK (activity_kind IN ('foreground', 'background')),
      connection_pending INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE queued_agent_inputs (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL UNIQUE,
      session_id TEXT NOT NULL,
      workspace_root_path TEXT NOT NULL,
      thinking_level TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE tool_calls (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT,
      status TEXT NOT NULL,
      subagent_json TEXT,
      content_json TEXT NOT NULL,
      raw_input_json TEXT,
      raw_output_json TEXT,
      locations_json TEXT NOT NULL,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      seq INTEGER,
      run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
      result_ref TEXT, change_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE session_usage (
      session_id TEXT PRIMARY KEY,
      usage_json TEXT NOT NULL,
      updated_at TEXT NOT NULL, change_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE message_turn_stats (
      message_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      usage_json TEXT,
      stop_reason TEXT,
      completed_at TEXT NOT NULL, change_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE turn_change_sets (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_message_id TEXT NOT NULL,
      provider_turn_id TEXT,
      source TEXT NOT NULL,
      coverage TEXT NOT NULL,
      files_json TEXT NOT NULL,
      additions INTEGER,
      deletions INTEGER,
      native_checkpoint_ref TEXT,
      host_before_checkpoint_ref TEXT,
      host_before_checkpoint_kind TEXT,
      host_after_checkpoint_ref TEXT,
      host_after_checkpoint_kind TEXT,
      host_recovery_checkpoint_ref TEXT,
      host_recovery_checkpoint_kind TEXT,
      outcome TEXT,
      native_files_json TEXT,
      undoable INTEGER,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, change_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
      UNIQUE (session_id, user_message_id)
    );
CREATE TABLE editor_views (
      session_id TEXT PRIMARY KEY,
      open_files_json TEXT NOT NULL,
      active_file TEXT,
      selections_json TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE agent_provider_sessions (
      session_id TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      provider_session_id TEXT,
      provider_state_json TEXT NOT NULL,
      provider_version TEXT,
      resumable INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, agent_type),
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE context_transfers (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('fork', 'agent_switch')),
      source_session_id TEXT NOT NULL,
      target_session_id TEXT NOT NULL,
      source_message_id TEXT,
      source_agent_types_json TEXT NOT NULL DEFAULT '[]',
      target_agent_type TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'consumed')),
      strategy TEXT CHECK (strategy IN ('full', 'delta', 'native')),
      covered_message_count INTEGER NOT NULL DEFAULT 0,
      handoff_text TEXT,
      consumed_by_message_id TEXT,
      created_at TEXT NOT NULL,
      consumed_at TEXT,
      FOREIGN KEY (target_session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE provider_configs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      api_key_secret_id TEXT,
      headers_json TEXT,
      compat_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE provider_models (
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      name TEXT NOT NULL,
      api TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL,
      context_limit INTEGER,
      output_limit INTEGER,
      capabilities_json TEXT,
      reasoning INTEGER NOT NULL DEFAULT 0,
      thinking_level_map_json TEXT,
      cost_json TEXT,
      compat_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_id, model_id),
      FOREIGN KEY (provider_id) REFERENCES provider_configs(id)
        ON DELETE CASCADE
    );
CREATE TABLE provider_model_overrides (
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      override_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_id, model_id),
      FOREIGN KEY (provider_id) REFERENCES provider_configs(id)
        ON DELETE CASCADE
    );
CREATE TABLE provider_secrets (
      id TEXT PRIMARY KEY,
      encrypted_value TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE agent_provider_defaults (
      agent_id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE agent_roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      provider_id TEXT,
      model_id TEXT,
      model_name TEXT,
      permission_mode TEXT,
      session_mode_id TEXT,
      reasoning_effort TEXT,
      service_tier TEXT,
      fast_mode INTEGER,
      thinking_level TEXT,
      opencode_agent TEXT,
      opencode_variant TEXT,
      instructions TEXT,
      description TEXT,
      skill_ids_json TEXT,
      avatar_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE workflow_definitions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      builtin INTEGER NOT NULL,
      definition_json TEXT NOT NULL,
      layout_json TEXT NOT NULL,
      default_bindings_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE workflow_runs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      workspace_root_path TEXT NOT NULL,
      root_prompt TEXT NOT NULL,
      definition_id TEXT NOT NULL,
      definition_version INTEGER NOT NULL,
      frozen_definition_json TEXT NOT NULL,
      frozen_bindings_json TEXT NOT NULL,
      status TEXT NOT NULL,
      current_step_id TEXT,
      revision INTEGER NOT NULL,
      transition_counts_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    );
CREATE TABLE workflow_step_runs (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      role TEXT,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
        ON DELETE CASCADE,
      UNIQUE(workflow_run_id, step_id)
    );
CREATE TABLE workflow_attempts (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL,
      step_run_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      executor_binding_json TEXT NOT NULL,
      session_id TEXT,
      runtime_identity_json TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (step_run_id) REFERENCES workflow_step_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL,
      UNIQUE(step_run_id, sequence)
    );
CREATE TABLE workflow_artifacts (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL,
      producer_attempt_id TEXT,
      schema_id TEXT NOT NULL,
      content_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      baseline_commit TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (producer_attempt_id) REFERENCES workflow_attempts(id)
        ON DELETE SET NULL
    );
CREATE TABLE workflow_gate_decisions (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL,
      step_run_id TEXT NOT NULL,
      decision TEXT NOT NULL,
      actor TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (step_run_id) REFERENCES workflow_step_runs(id)
        ON DELETE CASCADE
    );
CREATE TABLE workflow_suspensions (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL,
      step_run_id TEXT NOT NULL,
      attempt_id TEXT,
      reason TEXT NOT NULL,
      message TEXT,
      continuation_json TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (step_run_id) REFERENCES workflow_step_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (attempt_id) REFERENCES workflow_attempts(id)
        ON DELETE SET NULL
    );
CREATE TABLE workflow_actions (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL,
      step_run_id TEXT NOT NULL,
      type TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL,
      available_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_expires_at TEXT,
      result_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
        ON DELETE CASCADE,
      FOREIGN KEY (step_run_id) REFERENCES workflow_step_runs(id)
        ON DELETE CASCADE
    );
CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE command_receipts (
      key TEXT PRIMARY KEY,
      outcome_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
CREATE TABLE notes (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      workspace_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('note', 'folder')),
      title TEXT NOT NULL,
      icon TEXT,
      body_markdown TEXT NOT NULL DEFAULT '',
      doc_state BLOB,
      space_id TEXT NOT NULL DEFAULT 'local',
      sort_order INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (parent_id) REFERENCES notes(id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
    );
CREATE TABLE tags (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
CREATE TABLE note_tags (
      note_id TEXT NOT NULL,
      tag_id TEXT NOT NULL,
      PRIMARY KEY (note_id, tag_id),
      FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );
CREATE TABLE note_links (
      source_note_id TEXT NOT NULL,
      target_note_id TEXT,
      target_ref TEXT NOT NULL,
      kind TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_note_id, target_ref, kind),
      FOREIGN KEY (source_note_id) REFERENCES notes(id) ON DELETE CASCADE,
      FOREIGN KEY (target_note_id) REFERENCES notes(id) ON DELETE SET NULL
    );
CREATE TABLE issues (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description_markdown TEXT NOT NULL DEFAULT '',
      color TEXT,
      status TEXT NOT NULL DEFAULT 'backlog',
      priority TEXT NOT NULL DEFAULT 'none',
      workspace_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      space_id TEXT NOT NULL DEFAULT 'local',
      number INTEGER,
      parent_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
      completed_at TEXT,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
    );
CREATE TABLE issue_views (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      icon TEXT,
      group_by TEXT NOT NULL CHECK (
        group_by IN ('status', 'priority', 'label', 'workspace', 'parent')
      ),
      layout TEXT NOT NULL CHECK (layout IN ('board', 'list')),
      filters_json TEXT NOT NULL DEFAULT '[]',
      display_json TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      pinned_at TEXT
    );
CREATE TABLE issue_columns (
      field TEXT NOT NULL CHECK (field IN ('status', 'priority')),
      id TEXT NOT NULL,
      title TEXT NOT NULL,
      color TEXT,
      sort_order INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      category TEXT,
      PRIMARY KEY (field, id)
    );
CREATE TABLE issue_labels (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE issue_label_links (
      issue_id TEXT NOT NULL,
      label_id TEXT NOT NULL,
      PRIMARY KEY (issue_id, label_id),
      FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE,
      FOREIGN KEY (label_id) REFERENCES issue_labels(id) ON DELETE CASCADE
    );
CREATE TABLE issue_relations (
      issue_id TEXT NOT NULL,
      related_issue_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('blocks', 'related', 'duplicate')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (issue_id, related_issue_id, kind),
      FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE,
      FOREIGN KEY (related_issue_id) REFERENCES issues(id) ON DELETE CASCADE
    );
CREATE TABLE issue_events (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      actor_kind TEXT NOT NULL,
      actor_session_id TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
    );
CREATE TABLE issue_sessions (
      issue_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (issue_id, session_id),
      FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE teams (
      id TEXT PRIMARY KEY,
      lead_session_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL,
      status TEXT NOT NULL,
      roster_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (lead_session_id) REFERENCES sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    );
CREATE TABLE team_members (
      team_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      agent_role_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (team_id, session_id),
      UNIQUE (team_id, name),
      FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE team_tasks (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL,
      assignee_session_id TEXT,
      blocked_by_json TEXT NOT NULL DEFAULT '[]',
      evidence TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
    );
CREATE TABLE script_runs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      requester_session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      script TEXT NOT NULL,
      status TEXT NOT NULL,
      max_agents INTEGER NOT NULL,
      agent_count INTEGER NOT NULL,
      result_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
      FOREIGN KEY (requester_session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE script_run_agents (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      call_key TEXT,
      result_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (run_id) REFERENCES script_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE host_devices (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      revoked_at TEXT,
      public_key TEXT,
      push_platform TEXT,
      push_handle TEXT,
      push_updated_at TEXT,
      approved_at TEXT
    );
CREATE TABLE host_pairings (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      code_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      device_id TEXT,
      FOREIGN KEY (device_id) REFERENCES host_devices(id) ON DELETE SET NULL
    );
CREATE TABLE host_access_audit (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      subject TEXT,
      remote_address TEXT
    );
CREATE TABLE agent_capability_cache (
      agent_id TEXT NOT NULL,
      version TEXT NOT NULL,
      capabilities_json TEXT NOT NULL,
      probed_at TEXT NOT NULL,
      PRIMARY KEY (agent_id, version)
    );
CREATE TABLE decks (
      id TEXT PRIMARY KEY,
      workspace_id TEXT,
      title TEXT NOT NULL,
      content_json TEXT NOT NULL,
      slide_count INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
    );
CREATE TABLE entity_links (
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_kind, source_id, target_kind, target_id)
    );
CREATE TABLE personal_agents (
      id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL UNIQUE,
      home_session_id TEXT NOT NULL UNIQUE,
      soul TEXT,
      user_address TEXT,
      tool_profile TEXT NOT NULL DEFAULT 'full',
      allowed_skills_json TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      pinned_at TEXT,
      muted_at TEXT,
      sort_order REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      autonomy TEXT NOT NULL DEFAULT 'legacy',
      autonomy_notice_at TEXT,
      background INTEGER NOT NULL DEFAULT 1,
      background_session_id TEXT,
      queue_paused_at TEXT,
      queue_limit INTEGER NOT NULL DEFAULT 2,
      relay_roles_json TEXT,
      FOREIGN KEY (role_id) REFERENCES agent_roles(id),
      FOREIGN KEY (home_session_id) REFERENCES sessions(id)
    );
CREATE TABLE routines (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule_json TEXT NOT NULL,
      time_zone TEXT NOT NULL,
      access TEXT NOT NULL DEFAULT 'read-and-draft',
      deliver TEXT NOT NULL DEFAULT 'inbox',
      paused_reason TEXT,
      session_id TEXT,
      next_run_at TEXT,
      last_run_at TEXT,
      failure_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (agent_id) REFERENCES personal_agents(id)
    );
CREATE TABLE routine_runs (
      id TEXT PRIMARY KEY,
      routine_id TEXT NOT NULL,
      session_id TEXT,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT,
      error TEXT,
      outcome TEXT,
      question TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (routine_id) REFERENCES routines(id) ON DELETE CASCADE
    );
CREATE TABLE follow_ups (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      due_at TEXT NOT NULL,
      note TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      fired_at TEXT,
      canceled_at TEXT,
      goal_issue_id TEXT,
      FOREIGN KEY (agent_id) REFERENCES personal_agents(id)
    );
CREATE TABLE agent_requests (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      request_key TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      note TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      notified_at TEXT,
      options_json TEXT NOT NULL DEFAULT '[]',
      recommended TEXT,
      reason TEXT,
      answer_json TEXT,
      goal_issue_id TEXT,
      expires_at TEXT,
      reminded_at TEXT,
      superseded_by TEXT,
      background INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE push_outbox (
      id TEXT PRIMARY KEY,
      target_handle TEXT NOT NULL,
      plaintext TEXT NOT NULL,
      collapse_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
CREATE TABLE delegations (
      work_session_id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      requester_session_id TEXT NOT NULL,
      team_template_id TEXT,
      created_at TEXT NOT NULL,
      remote_host_id TEXT,
      remote_json TEXT,
      next_step TEXT,
      goal_issue_id TEXT,
      relay_of TEXT,
      agent_pinned INTEGER NOT NULL DEFAULT 0
    );
CREATE TABLE work_reports (
      session_id TEXT PRIMARY KEY,
      run_id TEXT,
      report_json TEXT,
      updated_at TEXT NOT NULL,
      handed_back_at TEXT,
      mode TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
CREATE TABLE assistant_goals (
      issue_id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      phase TEXT NOT NULL,
      done_when TEXT NOT NULL DEFAULT '',
      constraints_json TEXT NOT NULL DEFAULT '[]',
      conclusion TEXT,
      checks_json TEXT NOT NULL DEFAULT '[]',
      next_action TEXT,
      waiting_for TEXT,
      acceptance_steps_json TEXT NOT NULL DEFAULT '[]',
      deliverable INTEGER NOT NULL DEFAULT 0,
      plan_json TEXT,
      hold_json TEXT,
      snoozed_until TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
    );
CREATE TABLE assistant_events (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      urgent INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      origin_json TEXT,
      goal_issue_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      batch_id TEXT,
      created_at TEXT NOT NULL,
      handled_at TEXT
    );
CREATE TABLE assistant_batches (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      session_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT,
      report_json TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );
CREATE TABLE application_actions (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      goal_issue_id TEXT,
      connection_id TEXT NOT NULL,
      connection_revision TEXT NOT NULL,
      application_name TEXT NOT NULL,
      tool TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      args_preview TEXT NOT NULL,
      risk TEXT NOT NULL,
      basis TEXT,
      request_id TEXT,
      state TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );
CREATE TABLE application_grants (
      persona_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      goal_issue_id TEXT NOT NULL DEFAULT '',
      rule TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (persona_id, connection_id, tool, goal_issue_id)
    );
CREATE TABLE assistant_waits (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      goal_issue_id TEXT,
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      title TEXT NOT NULL,
      condition TEXT NOT NULL,
      baseline_json TEXT NOT NULL DEFAULT '{}',
      check_id TEXT,
      resume_session_id TEXT,
      note TEXT,
      failures_json TEXT NOT NULL DEFAULT '[]',
      attempt_limit INTEGER NOT NULL,
      deadline_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting',
      result TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
CREATE TABLE assistant_counters (
      persona_id TEXT NOT NULL,
      day TEXT NOT NULL,
      metric TEXT NOT NULL,
      value INTEGER NOT NULL,
      PRIMARY KEY (persona_id, day, metric)
    );
CREATE TABLE workspace_trust (
      workspace_id TEXT PRIMARY KEY,
      trusted_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    );
CREATE TABLE memory_entries (
      id TEXT PRIMARY KEY,
      project TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      kind TEXT,
      importance TEXT NOT NULL DEFAULT 'trivial',
      tags_json TEXT NOT NULL DEFAULT '[]',
      parent_id TEXT,
      supersedes_json TEXT NOT NULL DEFAULT '[]',
      superseded_by TEXT,
      see_also_json TEXT NOT NULL DEFAULT '[]',
      device TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
CREATE TABLE memory_entry_links (
      entry_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      remote_id TEXT NOT NULL,
      PRIMARY KEY (entry_id, provider)
    );
CREATE TABLE memory_entry_history (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id TEXT NOT NULL,
      action TEXT NOT NULL,
      title TEXT,
      content TEXT,
      actor TEXT,
      at TEXT NOT NULL
    );
CREATE TABLE sync_clock (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      seq INTEGER NOT NULL,
      database_id TEXT NOT NULL,
      tombstone_floor INTEGER NOT NULL DEFAULT 0
    );
CREATE TABLE sync_tombstones (
      change_seq INTEGER PRIMARY KEY,
      entity TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      session_id TEXT,
      deleted_at TEXT NOT NULL
    );
CREATE UNIQUE INDEX idx_runs_one_running_per_session
      ON runs(session_id) WHERE status = 'running';
CREATE INDEX idx_runs_session_started
      ON runs(session_id, started_at);
CREATE INDEX idx_queued_agent_inputs_session_sequence
      ON queued_agent_inputs(session_id, sequence);
CREATE INDEX idx_turn_change_sets_session
      ON turn_change_sets(session_id, updated_at);
CREATE INDEX idx_turn_change_sets_message
      ON turn_change_sets(session_id, message_id);
CREATE INDEX idx_context_transfers_target
      ON context_transfers(target_session_id, created_at);
CREATE INDEX idx_workflow_runs_updated
      ON workflow_runs(updated_at DESC, created_at DESC);
CREATE INDEX idx_workflow_step_runs_run
      ON workflow_step_runs(workflow_run_id, created_at);
CREATE INDEX idx_workflow_attempts_run_step
      ON workflow_attempts(workflow_run_id, step_run_id, sequence);
CREATE INDEX idx_workflow_attempts_session
      ON workflow_attempts(session_id);
CREATE INDEX idx_workflow_artifacts_run
      ON workflow_artifacts(workflow_run_id, created_at);
CREATE INDEX idx_workflow_gate_decisions_run
      ON workflow_gate_decisions(workflow_run_id, created_at);
CREATE INDEX idx_workflow_suspensions_run
      ON workflow_suspensions(workflow_run_id, created_at);
CREATE INDEX idx_workflow_actions_claim
      ON workflow_actions(status, available_at, lease_expires_at, created_at);
CREATE INDEX idx_command_receipts_created_at
      ON command_receipts(created_at);
CREATE INDEX idx_messages_session_created
      ON messages(session_id, created_at);
CREATE INDEX idx_tool_calls_session_started
      ON tool_calls(session_id, started_at);
CREATE INDEX idx_notes_parent_sort
      ON notes(parent_id, sort_order, title);
CREATE INDEX idx_notes_workspace
      ON notes(workspace_id);
CREATE INDEX idx_note_links_target
      ON note_links(target_note_id);
CREATE INDEX idx_issues_status_sort
      ON issues(status, sort_order);
CREATE INDEX idx_issues_priority_sort
      ON issues(priority, sort_order);
CREATE INDEX idx_issues_workspace
      ON issues(workspace_id);
CREATE INDEX idx_issue_columns_sort
      ON issue_columns(field, sort_order);
CREATE INDEX idx_issue_label_links_label
      ON issue_label_links(label_id);
CREATE INDEX idx_issue_relations_related
      ON issue_relations(related_issue_id);
CREATE INDEX idx_issue_events_issue_created
      ON issue_events(issue_id, created_at);
CREATE INDEX idx_issue_sessions_session
      ON issue_sessions(session_id);
CREATE INDEX idx_team_members_session
      ON team_members(session_id);
CREATE INDEX idx_script_runs_requester
      ON script_runs(requester_session_id, created_at);
CREATE INDEX idx_script_run_agents_run
      ON script_run_agents(run_id, created_at);
CREATE INDEX idx_host_access_audit_at
      ON host_access_audit(at);
CREATE INDEX idx_decks_updated_at ON decks(updated_at DESC);
CREATE INDEX idx_entity_links_target
      ON entity_links(target_kind, target_id);
CREATE UNIQUE INDEX idx_personal_agents_default
      ON personal_agents(is_default) WHERE is_default = 1;
CREATE INDEX idx_routines_agent
      ON routines(agent_id);
CREATE INDEX idx_routine_runs_routine_started
      ON routine_runs(routine_id, started_at DESC, id DESC);
CREATE INDEX idx_follow_ups_status_due
      ON follow_ups(status, due_at);
CREATE INDEX idx_follow_ups_agent
      ON follow_ups(agent_id, due_at);
CREATE UNIQUE INDEX idx_agent_requests_open_key
      ON agent_requests(session_id, request_key) WHERE status = 'open';
CREATE INDEX idx_agent_requests_status
      ON agent_requests(status, created_at);
CREATE INDEX idx_push_outbox_next_attempt
      ON push_outbox(next_attempt_at, created_at);
CREATE INDEX idx_delegations_persona
      ON delegations(persona_id, created_at);
CREATE INDEX idx_assistant_goals_persona
      ON assistant_goals(persona_id, phase);
CREATE INDEX idx_assistant_events_open
      ON assistant_events(status, persona_id, created_at);
CREATE INDEX idx_assistant_batches_open
      ON assistant_batches(persona_id, finished_at);
CREATE INDEX idx_application_actions_call
      ON application_actions(persona_id, connection_id, tool, args_hash);
CREATE INDEX idx_assistant_waits_status
      ON assistant_waits(status, created_at);
CREATE INDEX idx_memory_entries_project_updated
      ON memory_entries(project, updated_at DESC);
CREATE UNIQUE INDEX idx_memory_entry_links_remote
      ON memory_entry_links(provider, remote_id);
CREATE INDEX idx_memory_entry_history_entry
      ON memory_entry_history(entry_id, seq DESC);
CREATE UNIQUE INDEX idx_host_devices_public_key
    ON host_devices(public_key)
;
CREATE UNIQUE INDEX idx_messages_session_seq
      ON messages(session_id, seq);
CREATE UNIQUE INDEX idx_tool_calls_session_seq
      ON tool_calls(session_id, seq);
CREATE UNIQUE INDEX idx_sessions_imported_provider_session
      ON sessions(agent_type, imported_provider_session_id)
      WHERE imported_provider_session_id IS NOT NULL;
CREATE INDEX idx_sessions_change_seq ON sessions(change_seq);
CREATE INDEX idx_messages_change_seq ON messages(change_seq);
CREATE INDEX idx_tool_calls_change_seq ON tool_calls(change_seq);
CREATE INDEX idx_turn_change_sets_change_seq ON turn_change_sets(change_seq);
CREATE INDEX idx_message_turn_stats_change_seq ON message_turn_stats(change_seq);
CREATE INDEX idx_session_usage_change_seq ON session_usage(change_seq);
CREATE UNIQUE INDEX idx_issues_space_number
      ON issues(space_id, number);
CREATE INDEX idx_issues_parent
      ON issues(parent_id);
CREATE VIRTUAL TABLE note_fts USING fts5(
      note_id UNINDEXED,
      title,
      body,
      tokenize = 'trigram'
    );
CREATE VIRTUAL TABLE issue_fts USING fts5(
      issue_id UNINDEXED,
      title,
      body,
      tokenize = 'trigram'
    );
CREATE TRIGGER notes_fts_insert
    AFTER INSERT ON notes
    WHEN new.kind = 'note'
    BEGIN
      INSERT INTO note_fts(note_id, title, body)
      VALUES (new.id, new.title, new.body_markdown);
    END;
CREATE TRIGGER notes_fts_update
    AFTER UPDATE ON notes
    BEGIN
      DELETE FROM note_fts WHERE note_id = old.id;
      INSERT INTO note_fts(note_id, title, body)
      SELECT new.id, new.title, new.body_markdown
      WHERE new.kind = 'note';
    END;
CREATE TRIGGER notes_fts_delete
    AFTER DELETE ON notes
    BEGIN
      DELETE FROM note_fts WHERE note_id = old.id;
    END;
CREATE TRIGGER issues_fts_insert
    AFTER INSERT ON issues
    BEGIN
      INSERT INTO issue_fts(issue_id, title, body)
      VALUES (new.id, new.title, new.description_markdown);
    END;
CREATE TRIGGER issues_fts_update
    AFTER UPDATE ON issues
    BEGIN
      DELETE FROM issue_fts WHERE issue_id = old.id;
      INSERT INTO issue_fts(issue_id, title, body)
      VALUES (new.id, new.title, new.description_markdown);
    END;
CREATE TRIGGER issues_fts_delete
    AFTER DELETE ON issues
    BEGIN
      DELETE FROM issue_fts WHERE issue_id = old.id;
    END;
CREATE TRIGGER entity_links_sessions_deleted
    AFTER DELETE ON sessions
    BEGIN
      DELETE FROM entity_links
      WHERE (source_kind = 'session' AND source_id = OLD.id)
         OR (target_kind = 'session' AND target_id = OLD.id);
    END;
CREATE TRIGGER entity_links_notes_deleted
    AFTER DELETE ON notes
    BEGIN
      DELETE FROM entity_links
      WHERE (source_kind = 'note' AND source_id = OLD.id)
         OR (target_kind = 'note' AND target_id = OLD.id);
    END;
CREATE TRIGGER entity_links_issues_deleted
    AFTER DELETE ON issues
    BEGIN
      DELETE FROM entity_links
      WHERE (source_kind = 'issue' AND source_id = OLD.id)
         OR (target_kind = 'issue' AND target_id = OLD.id);
    END;
CREATE TRIGGER entity_links_decks_deleted
    AFTER DELETE ON decks
    BEGIN
      DELETE FROM entity_links
      WHERE (source_kind = 'deck' AND source_id = OLD.id)
         OR (target_kind = 'deck' AND target_id = OLD.id);
    END;
CREATE VIRTUAL TABLE memory_fts USING fts5(
      entry_id UNINDEXED,
      title,
      content,
      tags,
      tokenize = 'trigram'
    );
CREATE TRIGGER memory_entries_fts_insert
    AFTER INSERT ON memory_entries
    BEGIN
      INSERT INTO memory_fts(entry_id, title, content, tags)
      VALUES (new.id, new.title, new.content, new.tags_json);
    END;
CREATE TRIGGER memory_entries_fts_update
    AFTER UPDATE ON memory_entries
    BEGIN
      DELETE FROM memory_fts WHERE entry_id = old.id;
      INSERT INTO memory_fts(entry_id, title, content, tags)
      VALUES (new.id, new.title, new.content, new.tags_json);
    END;
CREATE TRIGGER memory_entries_fts_delete
    AFTER DELETE ON memory_entries
    BEGIN
      DELETE FROM memory_fts WHERE entry_id = old.id;
    END;
CREATE TRIGGER sync_sessions_inserted AFTER INSERT ON sessions
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE sessions SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_sessions_updated AFTER UPDATE ON sessions
    WHEN NEW.change_seq IS OLD.change_seq
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE sessions SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_sessions_deleted AFTER DELETE ON sessions
    
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      INSERT INTO sync_tombstones (change_seq, entity, entity_id, session_id, deleted_at)
      VALUES (
        (SELECT seq FROM sync_clock WHERE id = 1),
        'session',
        OLD.id,
        OLD.id,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END;
CREATE TRIGGER sync_messages_inserted AFTER INSERT ON messages
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE messages SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_messages_updated AFTER UPDATE ON messages
    WHEN NEW.change_seq IS OLD.change_seq
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE messages SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_messages_deleted AFTER DELETE ON messages
    WHEN EXISTS (SELECT 1 FROM sessions WHERE id = OLD.session_id)
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      INSERT INTO sync_tombstones (change_seq, entity, entity_id, session_id, deleted_at)
      VALUES (
        (SELECT seq FROM sync_clock WHERE id = 1),
        'message',
        OLD.id,
        OLD.session_id,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END;
CREATE TRIGGER sync_tool_calls_inserted AFTER INSERT ON tool_calls
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE tool_calls SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_tool_calls_updated AFTER UPDATE ON tool_calls
    WHEN NEW.change_seq IS OLD.change_seq
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE tool_calls SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_tool_calls_deleted AFTER DELETE ON tool_calls
    WHEN EXISTS (SELECT 1 FROM sessions WHERE id = OLD.session_id)
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      INSERT INTO sync_tombstones (change_seq, entity, entity_id, session_id, deleted_at)
      VALUES (
        (SELECT seq FROM sync_clock WHERE id = 1),
        'toolCall',
        OLD.id,
        OLD.session_id,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END;
CREATE TRIGGER sync_turn_change_sets_inserted AFTER INSERT ON turn_change_sets
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE turn_change_sets SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_turn_change_sets_updated AFTER UPDATE ON turn_change_sets
    WHEN NEW.change_seq IS OLD.change_seq
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE turn_change_sets SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_turn_change_sets_deleted AFTER DELETE ON turn_change_sets
    WHEN EXISTS (SELECT 1 FROM sessions WHERE id = OLD.session_id)
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      INSERT INTO sync_tombstones (change_seq, entity, entity_id, session_id, deleted_at)
      VALUES (
        (SELECT seq FROM sync_clock WHERE id = 1),
        'turnChangeSet',
        OLD.id,
        OLD.session_id,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END;
CREATE TRIGGER sync_message_turn_stats_inserted AFTER INSERT ON message_turn_stats
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE message_turn_stats SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_message_turn_stats_updated AFTER UPDATE ON message_turn_stats
    WHEN NEW.change_seq IS OLD.change_seq
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE message_turn_stats SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_session_usage_inserted AFTER INSERT ON session_usage
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE session_usage SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
CREATE TRIGGER sync_session_usage_updated AFTER UPDATE ON session_usage
    WHEN NEW.change_seq IS OLD.change_seq
    BEGIN
      UPDATE sync_clock SET seq = seq + 1 WHERE id = 1;
      UPDATE session_usage SET change_seq = (SELECT seq FROM sync_clock WHERE id = 1) WHERE rowid = NEW.rowid;
    END;
INSERT INTO sync_clock (id, seq, database_id) VALUES (1, 0, 'historicalfixture00000000000060');
PRAGMA application_id = 1129268053;
PRAGMA user_version = 60;
