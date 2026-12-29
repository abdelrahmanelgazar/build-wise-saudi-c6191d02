export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      boq_items: {
        Row: {
          analysis_revision: number | null
          cell_styles: Json | null
          created_at: string
          description_ar: string
          description_en: string | null
          equipment_cost: number | null
          excel_row_index: number | null
          excel_version_id: string | null
          id: string
          imported_unit_rate: number | null
          is_group: boolean
          is_included_elsewhere: boolean | null
          item_no: string
          labor_cost: number | null
          level: number
          manual_unit_price: number | null
          material_cost: number | null
          note: string | null
          note_cell_ref: string | null
          parent_id: string | null
          pricing_status: string | null
          project_id: string | null
          quantity: number | null
          rate_cell_ref: string | null
          rate_source: string | null
          raw_row: Json | null
          row_kind: string | null
          sheet_name: string | null
          sort_order: number
          subcontractor_cost: number | null
          quality_control_cost: number | null
          tender_id: string | null
          total_cell_ref: string | null
          unit: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          analysis_revision?: number | null
          cell_styles?: Json | null
          created_at?: string
          description_ar: string
          description_en?: string | null
          equipment_cost?: number | null
          excel_row_index?: number | null
          excel_version_id?: string | null
          id?: string
          imported_unit_rate?: number | null
          is_group?: boolean
          is_included_elsewhere?: boolean | null
          item_no: string
          labor_cost?: number | null
          level?: number
          manual_unit_price?: number | null
          material_cost?: number | null
          note?: string | null
          note_cell_ref?: string | null
          parent_id?: string | null
          pricing_status?: string | null
          project_id?: string | null
          quantity?: number | null
          rate_cell_ref?: string | null
          rate_source?: string | null
          raw_row?: Json | null
          row_kind?: string | null
          sheet_name?: string | null
          sort_order?: number
          subcontractor_cost?: number | null
          quality_control_cost?: number | null
          tender_id?: string | null
          total_cell_ref?: string | null
          unit?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          analysis_revision?: number | null
          cell_styles?: Json | null
          created_at?: string
          description_ar?: string
          description_en?: string | null
          equipment_cost?: number | null
          excel_row_index?: number | null
          excel_version_id?: string | null
          id?: string
          imported_unit_rate?: number | null
          is_group?: boolean
          is_included_elsewhere?: boolean | null
          item_no?: string
          labor_cost?: number | null
          level?: number
          manual_unit_price?: number | null
          material_cost?: number | null
          note?: string | null
          note_cell_ref?: string | null
          parent_id?: string | null
          pricing_status?: string | null
          project_id?: string | null
          quantity?: number | null
          rate_cell_ref?: string | null
          rate_source?: string | null
          raw_row?: Json | null
          row_kind?: string | null
          sheet_name?: string | null
          sort_order?: number
          subcontractor_cost?: number | null
          quality_control_cost?: number | null
          tender_id?: string | null
          total_cell_ref?: string | null
          unit?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "boq_items_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "boq_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_items_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      price_analysis_items: {
        Row: {
          boq_item_id: string
          cell_styles: Json | null
          consumption_rate: number | null
          copied_unit: string | null
          copied_unit_price: number | null
          created_at: string
          description_ar: string
          description_en: string | null
          execution_method: string | null
          id: string
          line_note: string | null
          manually_modified_after_recall: boolean
          material_category: string | null
          productivity: number | null
          project_id: string | null
          quantity: number
          quote_document_id: string | null
          quote_id: string | null
          quote_item_id: string | null
          quote_version: number | null
          rate_kind: string | null
          recall_batch_id: string | null
          resource_id: string | null
          resource_type: Database["public"]["Enums"]["resource_type"]
          scope_tag: string | null
          sort_order: number
          source_template_code: string | null
          source_template_version: number | null
          supplier_quote_id: string | null
          tender_id: string | null
          unit: string
          unit_price: number
          user_id: string
          waste_pct: number | null
        }
        Insert: {
          boq_item_id: string
          cell_styles?: Json | null
          consumption_rate?: number | null
          copied_unit?: string | null
          copied_unit_price?: number | null
          created_at?: string
          description_ar: string
          description_en?: string | null
          execution_method?: string | null
          id?: string
          line_note?: string | null
          manually_modified_after_recall?: boolean
          material_category?: string | null
          productivity?: number | null
          project_id?: string | null
          quantity?: number
          quote_document_id?: string | null
          quote_id?: string | null
          quote_item_id?: string | null
          quote_version?: number | null
          rate_kind?: string | null
          recall_batch_id?: string | null
          resource_id?: string | null
          resource_type: Database["public"]["Enums"]["resource_type"]
          scope_tag?: string | null
          sort_order?: number
          source_template_code?: string | null
          source_template_version?: number | null
          supplier_quote_id?: string | null
          tender_id?: string | null
          unit: string
          unit_price?: number
          user_id: string
          waste_pct?: number | null
        }
        Update: {
          boq_item_id?: string
          cell_styles?: Json | null
          consumption_rate?: number | null
          copied_unit?: string | null
          copied_unit_price?: number | null
          created_at?: string
          description_ar?: string
          description_en?: string | null
          execution_method?: string | null
          id?: string
          line_note?: string | null
          manually_modified_after_recall?: boolean
          material_category?: string | null
          productivity?: number | null
          project_id?: string | null
          quantity?: number
          quote_document_id?: string | null
          quote_id?: string | null
          quote_item_id?: string | null
          quote_version?: number | null
          rate_kind?: string | null
          recall_batch_id?: string | null
          resource_id?: string | null
          resource_type?: Database["public"]["Enums"]["resource_type"]
          scope_tag?: string | null
          sort_order?: number
          source_template_code?: string | null
          source_template_version?: number | null
          supplier_quote_id?: string | null
          tender_id?: string | null
          unit?: string
          unit_price?: number
          user_id?: string
          waste_pct?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "price_analysis_items_boq_item_id_fkey"
            columns: ["boq_item_id"]
            isOneToOne: false
            referencedRelation: "boq_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_analysis_items_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_analysis_items_resource_id_fkey"
            columns: ["resource_id"]
            isOneToOne: false
            referencedRelation: "resources"
            referencedColumns: ["id"]
          },
        ]
      }
      price_analysis_markup: {
        Row: {
          boq_item_id: string
          indirect_pct: number
          manual_unit_price: number | null
          overhead_pct: number
          pricing_policy: string | null
          profit_pct: number
          project_id: string | null
          risk_pct: number
          round_up_rate: boolean | null
          tender_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          boq_item_id: string
          indirect_pct?: number
          manual_unit_price?: number | null
          overhead_pct?: number
          pricing_policy?: string | null
          profit_pct?: number
          project_id?: string | null
          risk_pct?: number
          round_up_rate?: boolean | null
          tender_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          boq_item_id?: string
          indirect_pct?: number
          manual_unit_price?: number | null
          overhead_pct?: number
          pricing_policy?: string | null
          profit_pct?: number
          project_id?: string | null
          risk_pct?: number
          round_up_rate?: boolean | null
          tender_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "price_analysis_markup_boq_item_id_fkey"
            columns: ["boq_item_id"]
            isOneToOne: true
            referencedRelation: "boq_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "price_analysis_markup_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_files: {
        Row: {
          category: string | null
          created_at: string
          file_name: string
          file_path: string
          file_size: number | null
          file_type: string | null
          id: string
          project_id: string
          user_id: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          file_name: string
          file_path: string
          file_size?: number | null
          file_type?: string | null
          id?: string
          project_id: string
          user_id: string
        }
        Update: {
          category?: string | null
          created_at?: string
          file_name?: string
          file_path?: string
          file_size?: number | null
          file_type?: string | null
          id?: string
          project_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_files_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      projects: {
        Row: {
          area: string | null
          budget: number | null
          client_id: string | null
          client_name: string | null
          code: string | null
          company_client_link_id: string | null
          company_id: string | null
          company_name: string | null
          contract_type: string | null
          created_at: string
          duration: string | null
          end_date: string | null
          estimated_value: number | null
          excel_headers: Json | null
          excel_pre_headers: Json | null
          excel_sheets_order: string[] | null
          financial_requirements: string | null
          id: string
          last_rfi_date: string | null
          last_submit_date: string | null
          location: string | null
          name: string
          note: string | null
          notes: string | null
          project_no: number | null
          scope_of_work: string | null
          start_date: string | null
          status: Database["public"]["Enums"]["project_status"]
          submission_date: string | null
          technical_requirements: string | null
          tender_entry_date: string | null
          updated_at: string
          user_id: string
          workspace_id: string
        }
        Insert: {
          area?: string | null
          budget?: number | null
          client_id?: string | null
          client_name?: string | null
          code?: string | null
          company_client_link_id?: string | null
          company_id?: string | null
          company_name?: string | null
          contract_type?: string | null
          created_at?: string
          duration?: string | null
          end_date?: string | null
          estimated_value?: number | null
          excel_headers?: Json | null
          excel_pre_headers?: Json | null
          excel_sheets_order?: string[] | null
          financial_requirements?: string | null
          id?: string
          last_rfi_date?: string | null
          last_submit_date?: string | null
          location?: string | null
          name: string
          note?: string | null
          notes?: string | null
          project_no?: number | null
          scope_of_work?: string | null
          start_date?: string | null
          status?: Database["public"]["Enums"]["project_status"]
          submission_date?: string | null
          technical_requirements?: string | null
          tender_entry_date?: string | null
          updated_at?: string
          user_id: string
          workspace_id?: string
        }
        Update: {
          area?: string | null
          budget?: number | null
          client_id?: string | null
          client_name?: string | null
          code?: string | null
          company_client_link_id?: string | null
          company_id?: string | null
          company_name?: string | null
          contract_type?: string | null
          created_at?: string
          duration?: string | null
          end_date?: string | null
          estimated_value?: number | null
          excel_headers?: Json | null
          excel_pre_headers?: Json | null
          excel_sheets_order?: string[] | null
          financial_requirements?: string | null
          id?: string
          last_rfi_date?: string | null
          last_submit_date?: string | null
          location?: string | null
          name?: string
          note?: string | null
          notes?: string | null
          project_no?: number | null
          scope_of_work?: string | null
          start_date?: string | null
          status?: Database["public"]["Enums"]["project_status"]
          submission_date?: string | null
          technical_requirements?: string | null
          tender_entry_date?: string | null
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      resources: {
        Row: {
          archived_at: string | null
          code: string | null
          company_id: string | null
          created_at: string
          division: string | null
          id: string
          name_ar: string
          name_en: string | null
          notes: string | null
          project_id: string | null
          supplier_name: string | null
          type: Database["public"]["Enums"]["resource_type"]
          unit: string
          unit_price: number | null
          updated_at: string
          user_id: string
          workspace_id: string
        }
        Insert: {
          archived_at?: string | null
          code?: string | null
          company_id?: string | null
          created_at?: string
          division?: string | null
          id?: string
          name_ar: string
          name_en?: string | null
          notes?: string | null
          project_id?: string | null
          supplier_name?: string | null
          type: Database["public"]["Enums"]["resource_type"]
          unit: string
          unit_price?: number | null
          updated_at?: string
          user_id: string
          workspace_id?: string
        }
        Update: {
          archived_at?: string | null
          code?: string | null
          company_id?: string | null
          created_at?: string
          division?: string | null
          id?: string
          name_ar?: string
          name_en?: string | null
          notes?: string | null
          project_id?: string | null
          supplier_name?: string | null
          type?: Database["public"]["Enums"]["resource_type"]
          unit?: string
          unit_price?: number | null
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "resources_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      clients: {
        Row: {
          archived_at: string | null
          code: string
          contacts: Json | null
          created_at: string
          id: string
          name: string
          notes: string | null
          sector: string | null
          status: string
          type: string
          updated_at: string
          workspace_id: string | null
        }
        Insert: {
          archived_at?: string | null
          code: string
          contacts?: Json | null
          created_at?: string
          id?: string
          name: string
          notes?: string | null
          sector?: string | null
          status?: string
          type?: string
          updated_at?: string
          workspace_id?: string | null
        }
        Update: {
          archived_at?: string | null
          code?: string
          contacts?: Json | null
          created_at?: string
          id?: string
          name?: string
          notes?: string | null
          sector?: string | null
          status?: string
          type?: string
          updated_at?: string
          workspace_id?: string | null
        }
        Relationships: []
      }
      tenders: {
        Row: {
          client_id: string | null
          client_name: string | null
          created_at: string
          currency: string | null
          estimated_value: number | null
          id: string
          notes: string | null
          package_name: string | null
          project_id: string
          responsible_person: string | null
          rfi_deadline: string | null
          status: string
          status_reason: string | null
          submission_deadline: string | null
          submission_time: string | null
          submitted_amount: number | null
          submitted_at: string | null
          tender_no: string
          title: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          client_id?: string | null
          client_name?: string | null
          created_at?: string
          currency?: string | null
          estimated_value?: number | null
          id?: string
          notes?: string | null
          package_name?: string | null
          project_id: string
          responsible_person?: string | null
          rfi_deadline?: string | null
          status?: string
          status_reason?: string | null
          submission_deadline?: string | null
          submission_time?: string | null
          submitted_amount?: number | null
          submitted_at?: string | null
          tender_no: string
          title: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          client_id?: string | null
          client_name?: string | null
          created_at?: string
          currency?: string | null
          estimated_value?: number | null
          id?: string
          notes?: string | null
          package_name?: string | null
          project_id?: string
          responsible_person?: string | null
          rfi_deadline?: string | null
          status?: string
          status_reason?: string | null
          submission_deadline?: string | null
          submission_time?: string | null
          submitted_amount?: number | null
          submitted_at?: string | null
          tender_no?: string
          title?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      tender_transitions: {
        Row: {
          changed_by: string | null
          created_at: string
          from_status: string
          id: string
          reason: string | null
          tender_id: string
          to_status: string
        }
        Insert: {
          changed_by?: string | null
          created_at?: string
          from_status: string
          id?: string
          reason?: string | null
          tender_id: string
          to_status: string
        }
        Update: {
          changed_by?: string | null
          created_at?: string
          from_status?: string
          id?: string
          reason?: string | null
          tender_id?: string
          to_status?: string
        }
        Relationships: []
      }
      workspaces: {
        Row: {
          created_at: string
          id: string
          mode: string
          name: string
          owner_user_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          mode?: string
          name: string
          owner_user_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          mode?: string
          name?: string
          owner_user_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      legacy_migration_audit: {
        Row: {
          captured_at: string | null
          created_at: string
          details: Json | null
          entity_id: string | null
          entity_type: string | null
          id: string
          reason: string | null
          record_type: string
          resolved_at: string | null
          resolved_by: string | null
          total_boq_items: number | null
          total_budget: number | null
          total_clients: number | null
          total_estimated_value: number | null
          total_projects: number | null
          workspace_id: string | null
        }
        Insert: {
          captured_at?: string | null
          created_at?: string
          details?: Json | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          reason?: string | null
          record_type: string
          resolved_at?: string | null
          resolved_by?: string | null
          total_boq_items?: number | null
          total_budget?: number | null
          total_clients?: number | null
          total_estimated_value?: number | null
          total_projects?: number | null
          workspace_id?: string | null
        }
        Update: {
          captured_at?: string | null
          created_at?: string
          details?: Json | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          reason?: string | null
          record_type?: string
          resolved_at?: string | null
          resolved_by?: string | null
          total_boq_items?: number | null
          total_budget?: number | null
          total_clients?: number | null
          total_estimated_value?: number | null
          total_projects?: number | null
          workspace_id?: string | null
        }
        Relationships: []
      }
      companies: {
        Row: {
          archived_at: string | null
          code: string | null
          cr_number: string | null
          created_at: string
          default_indirect_pct: number | null
          default_overhead_pct: number | null
          default_profit_pct: number | null
          email: string | null
          id: string
          name: string
          phone: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          archived_at?: string | null
          code?: string | null
          cr_number?: string | null
          created_at?: string
          default_indirect_pct?: number | null
          default_overhead_pct?: number | null
          default_profit_pct?: number | null
          email?: string | null
          id?: string
          name: string
          phone?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          archived_at?: string | null
          code?: string | null
          cr_number?: string | null
          created_at?: string
          default_indirect_pct?: number | null
          default_overhead_pct?: number | null
          default_profit_pct?: number | null
          email?: string | null
          id?: string
          name?: string
          phone?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: []
      }
      company_client_links: {
        Row: {
          archived_at: string | null
          client_id: string
          company_id: string
          contact_email: string | null
          contact_name: string | null
          contact_phone: string | null
          created_at: string
          id: string
          workspace_id: string
        }
        Insert: {
          archived_at?: string | null
          client_id: string
          company_id: string
          contact_email?: string | null
          contact_name?: string | null
          contact_phone?: string | null
          created_at?: string
          id?: string
          workspace_id: string
        }
        Update: {
          archived_at?: string | null
          client_id?: string
          company_id?: string
          contact_email?: string | null
          contact_name?: string | null
          contact_phone?: string | null
          created_at?: string
          id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      tender_submissions: {
        Row: {
          currency: string
          document_ref: string | null
          grand_total_with_vat: number
          id: string
          idempotency_key: string
          items_snapshot: Json
          net_selling_price: number
          pricing_policy: string
          project_id: string
          submitted_at: string
          submitted_by: string
          tender_id: string
          total_direct_cost: number
          vat_amount: number
          vat_rate: number
          version_no: number
        }
        Insert: {
          currency?: string
          document_ref?: string | null
          grand_total_with_vat: number
          id?: string
          idempotency_key: string
          items_snapshot: Json
          net_selling_price: number
          pricing_policy?: string
          project_id: string
          submitted_at?: string
          submitted_by: string
          tender_id: string
          total_direct_cost: number
          vat_amount: number
          vat_rate?: number
          version_no: number
        }
        Update: never
        Relationships: []
      }
      supplier_quotes: {
        Row: {
          archived_at: string | null
          city: string | null
          company_id: string | null
          created_at: string
          created_by: string | null
          currency: string
          delivery_terms: string | null
          id: string
          idempotency_key: string | null
          project_id: string | null
          quote_date: string | null
          quote_no: string | null
          request_payload_hash: string | null
          scope: string | null
          source_sha256: string | null
          status: string
          supplier_name: string
          transport_included: boolean
          triage_summary: Json | null
          validity_date: string | null
          vat_included: boolean
          version_no: number
          work_type: string | null
          workspace_id: string
        }
        Insert: {
          archived_at?: string | null
          city?: string | null
          company_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          delivery_terms?: string | null
          id?: string
          idempotency_key?: string | null
          project_id?: string | null
          quote_date?: string | null
          quote_no?: string | null
          request_payload_hash?: string | null
          scope?: string | null
          source_sha256?: string | null
          status?: string
          supplier_name: string
          transport_included?: boolean
          triage_summary?: Json | null
          validity_date?: string | null
          vat_included?: boolean
          version_no?: number
          work_type?: string | null
          workspace_id: string
        }
        Update: {
          archived_at?: string | null
          city?: string | null
          company_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          delivery_terms?: string | null
          id?: string
          idempotency_key?: string | null
          project_id?: string | null
          quote_date?: string | null
          quote_no?: string | null
          request_payload_hash?: string | null
          scope?: string | null
          source_sha256?: string | null
          status?: string
          supplier_name?: string
          transport_included?: boolean
          triage_summary?: Json | null
          validity_date?: string | null
          vat_included?: boolean
          version_no?: number
          work_type?: string | null
          workspace_id?: string
        }
        Relationships: []
      }
      supplier_quote_items: {
        Row: {
          base_unit: string | null
          city: string | null
          conditional_charges: Json
          conditional_selected_by: string | null
          created_at: string
          delivery_condition: string | null
          delivery_scope: string
          document_id: string | null
          fixed_order_fee: number
          id: string
          is_lump_sum: boolean
          measurement_basis: string | null
          min_order_charge: number
          min_order_qty: number
          original_unit_price: number | null
          pack_price: number
          pack_size: number
          pricing_unit: string
          quote_id: string
          resource_id: string | null
          resource_type: Database["public"]["Enums"]["resource_type"]
          scope_tag: string | null
          shift_hours: number
          source_cell_ref: string | null
          source_page: number | null
          specification: string
          tax_basis: string
          terms: string | null
          transport_included: boolean
          unit_conversion_factor: number
          unit_price: number
          vat_included: boolean
          waste_pct: number
        }
        Insert: {
          base_unit?: string | null
          city?: string | null
          conditional_charges?: Json
          conditional_selected_by?: string | null
          created_at?: string
          delivery_condition?: string | null
          delivery_scope?: string
          document_id?: string | null
          fixed_order_fee?: number
          id?: string
          is_lump_sum?: boolean
          measurement_basis?: string | null
          min_order_charge?: number
          min_order_qty?: number
          original_unit_price?: number | null
          pack_price?: number
          pack_size?: number
          pricing_unit: string
          quote_id: string
          resource_id?: string | null
          resource_type?: Database["public"]["Enums"]["resource_type"]
          scope_tag?: string | null
          shift_hours?: number
          source_cell_ref?: string | null
          source_page?: number | null
          specification: string
          tax_basis?: string
          terms?: string | null
          transport_included?: boolean
          unit_conversion_factor?: number
          unit_price?: number
          vat_included?: boolean
          waste_pct?: number
        }
        Update: {
          base_unit?: string | null
          city?: string | null
          conditional_charges?: Json
          conditional_selected_by?: string | null
          created_at?: string
          delivery_condition?: string | null
          delivery_scope?: string
          document_id?: string | null
          fixed_order_fee?: number
          id?: string
          is_lump_sum?: boolean
          measurement_basis?: string | null
          min_order_charge?: number
          min_order_qty?: number
          original_unit_price?: number | null
          pack_price?: number
          pack_size?: number
          pricing_unit?: string
          quote_id?: string
          resource_id?: string | null
          resource_type?: Database["public"]["Enums"]["resource_type"]
          scope_tag?: string | null
          shift_hours?: number
          source_cell_ref?: string | null
          source_page?: number | null
          specification?: string
          tax_basis?: string
          terms?: string | null
          transport_included?: boolean
          unit_conversion_factor?: number
          unit_price?: number
          vat_included?: boolean
          waste_pct?: number
        }
        Relationships: []
      }
      supplier_quote_documents: {
        Row: {
          created_at: string
          file_role: string
          file_sha256: string
          file_size_bytes: number
          id: string
          mime_type: string | null
          object_key: string
          original_file_name: string
          project_id: string
          quote_id: string | null
          upload_status: string
          uploaded_at: string
          uploaded_by: string | null
          workspace_id: string
        }
        Insert: {
          created_at?: string
          file_role?: string
          file_sha256: string
          file_size_bytes?: number
          id?: string
          mime_type?: string | null
          object_key: string
          original_file_name: string
          project_id: string
          quote_id?: string | null
          upload_status?: string
          uploaded_at?: string
          uploaded_by?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          file_role?: string
          file_sha256?: string
          file_size_bytes?: number
          id?: string
          mime_type?: string | null
          object_key?: string
          original_file_name?: string
          project_id?: string
          quote_id?: string | null
          upload_status?: string
          uploaded_at?: string
          uploaded_by?: string | null
          workspace_id?: string
        }
        Relationships: []
      }
      supplier_quotation_audit_events: {
        Row: {
          action: string
          actor_id: string
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          metadata: Json
          project_id: string
        }
        Insert: {
          action: string
          actor_id?: string
          created_at?: string
          entity_id: string
          entity_type: string
          id?: string
          metadata?: Json
          project_id: string
        }
        Update: {
          action?: string
          actor_id?: string
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          metadata?: Json
          project_id?: string
        }
        Relationships: []
      }
      ai_chat_sessions: {
        Row: {
          created_at: string
          created_by: string
          estimate_version_no: number
          id: string
          project_id: string
          tender_id: string | null
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string
          estimate_version_no?: number
          id?: string
          project_id: string
          tender_id?: string | null
          title?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          estimate_version_no?: number
          id?: string
          project_id?: string
          tender_id?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      ai_chat_messages: {
        Row: {
          body: string
          created_at: string
          diagnostics: Json
          id: string
          preview_batch_id: string | null
          project_id: string
          provider: string | null
          referenced_item_ids: Json
          request_id: string | null
          sender: string
          session_id: string
          tool_results: Json
        }
        Insert: {
          body: string
          created_at?: string
          diagnostics?: Json
          id?: string
          preview_batch_id?: string | null
          project_id: string
          provider?: string | null
          referenced_item_ids?: Json
          request_id?: string | null
          sender: string
          session_id: string
          tool_results?: Json
        }
        Update: {
          body?: string
          created_at?: string
          diagnostics?: Json
          id?: string
          preview_batch_id?: string | null
          project_id?: string
          provider?: string | null
          referenced_item_ids?: Json
          request_id?: string | null
          sender?: string
          session_id?: string
          tool_results?: Json
        }
        Relationships: []
      }
      ai_pricing_batches: {
        Row: {
          applied_at: string | null
          applied_count: number
          created_at: string
          created_by: string
          estimate_version_no: number
          excluded_count: number
          id: string
          idempotency_key: string
          missing_price_count: number
          preview_id: string
          project_id: string
          ready_count: number
          rolled_back_at: string | null
          session_id: string | null
          status: string
          tender_id: string | null
        }
        Insert: {
          applied_at?: string | null
          applied_count?: number
          created_at?: string
          created_by?: string
          estimate_version_no?: number
          excluded_count?: number
          id?: string
          idempotency_key: string
          missing_price_count?: number
          preview_id?: string
          project_id: string
          ready_count?: number
          rolled_back_at?: string | null
          session_id?: string | null
          status?: string
          tender_id?: string | null
        }
        Update: {
          applied_at?: string | null
          applied_count?: number
          created_at?: string
          created_by?: string
          estimate_version_no?: number
          excluded_count?: number
          id?: string
          idempotency_key?: string
          missing_price_count?: number
          preview_id?: string
          project_id?: string
          ready_count?: number
          rolled_back_at?: string | null
          session_id?: string | null
          status?: string
          tender_id?: string | null
        }
        Relationships: []
      }
      ai_pricing_batch_items: {
        Row: {
          batch_id: string
          boq_item_id: string
          conflict_reasons: Json
          direct_unit_cost: number | null
          error_message: string | null
          id: string
          line_total_selling: number | null
          price_sources: Json
          project_id: string
          recall_batch_id: string | null
          selling_unit_rate: number | null
          status: string
          template_code: string | null
          template_version: number | null
          updated_at: string
        }
        Insert: {
          batch_id: string
          boq_item_id: string
          conflict_reasons?: Json
          direct_unit_cost?: number | null
          error_message?: string | null
          id?: string
          line_total_selling?: number | null
          price_sources?: Json
          project_id: string
          recall_batch_id?: string | null
          selling_unit_rate?: number | null
          status?: string
          template_code?: string | null
          template_version?: number | null
          updated_at?: string
        }
        Update: {
          batch_id?: string
          boq_item_id?: string
          conflict_reasons?: Json
          direct_unit_cost?: number | null
          error_message?: string | null
          id?: string
          line_total_selling?: number | null
          price_sources?: Json
          project_id?: string
          recall_batch_id?: string | null
          selling_unit_rate?: number | null
          status?: string
          template_code?: string | null
          template_version?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      ai_provider_diagnostics: {
        Row: {
          created_at: string
          created_by: string
          error_category: string
          id: string
          latency_ms: number
          model: string | null
          project_id: string
          provider: string
          request_id: string
          status_code: number | null
          token_usage: Json
        }
        Insert: {
          created_at?: string
          created_by?: string
          error_category?: string
          id?: string
          latency_ms?: number
          model?: string | null
          project_id: string
          provider: string
          request_id: string
          status_code?: number | null
          token_usage?: Json
        }
        Update: {
          created_at?: string
          created_by?: string
          error_category?: string
          id?: string
          latency_ms?: number
          model?: string | null
          project_id?: string
          provider?: string
          request_id?: string
          status_code?: number | null
          token_usage?: Json
        }
        Relationships: []
      }
      ai_model_catalog_entries: {
        Row: {
          capabilities: Json
          created_at: string
          deprecated_reason: string | null
          display_name: string
          expires_at: string
          fetched_at: string
          id: string
          is_available: boolean
          model_id: string
          pricing_summary: Json
          provider: string
          scope_key: string
          updated_at: string
          user_id: string
        }
        Insert: {
          capabilities?: Json
          created_at?: string
          deprecated_reason?: string | null
          display_name?: string
          expires_at?: string
          fetched_at?: string
          id?: string
          is_available?: boolean
          model_id: string
          pricing_summary?: Json
          provider: string
          scope_key?: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          capabilities?: Json
          created_at?: string
          deprecated_reason?: string | null
          display_name?: string
          expires_at?: string
          fetched_at?: string
          id?: string
          is_available?: boolean
          model_id?: string
          pricing_summary?: Json
          provider?: string
          scope_key?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ai_provider_profiles: {
        Row: {
          base_url: string | null
          created_at: string
          display_label: string
          has_api_key: boolean
          id: string
          is_active: boolean
          key_hint: string | null
          last_checked_at: string | null
          last_status: string | null
          model: string
          provider: string
          updated_at: string
          user_id: string
        }
        Insert: {
          base_url?: string | null
          created_at?: string
          display_label?: string
          has_api_key?: boolean
          id?: string
          is_active?: boolean
          key_hint?: string | null
          last_checked_at?: string | null
          last_status?: string | null
          model?: string
          provider: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          base_url?: string | null
          created_at?: string
          display_label?: string
          has_api_key?: boolean
          id?: string
          is_active?: boolean
          key_hint?: string | null
          last_checked_at?: string | null
          last_status?: string | null
          model?: string
          provider?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ai_task_routing_policies: {
        Row: {
          allow_data_sharing_with_provider: boolean
          allowed_providers: Json
          anonymize_parties: boolean
          budget_cap_sar: number | null
          created_at: string
          fallback_model_id: string | null
          fallback_provider: string | null
          free_only_mode: boolean
          id: string
          last_qualification_result: Json
          previous_active_policy_id: string | null
          primary_model_id: string
          primary_provider: string
          prompt_version: string
          schema_version: string
          status: string
          task_type: string
          updated_at: string
          user_id: string
          version_no: number
          workspace_id: string | null
        }
        Insert: {
          allow_data_sharing_with_provider?: boolean
          allowed_providers?: Json
          anonymize_parties?: boolean
          budget_cap_sar?: number | null
          created_at?: string
          fallback_model_id?: string | null
          fallback_provider?: string | null
          free_only_mode?: boolean
          id?: string
          last_qualification_result?: Json
          previous_active_policy_id?: string | null
          primary_model_id?: string
          primary_provider?: string
          prompt_version?: string
          schema_version?: string
          status?: string
          task_type: string
          updated_at?: string
          user_id?: string
          version_no?: number
          workspace_id?: string | null
        }
        Update: {
          allow_data_sharing_with_provider?: boolean
          allowed_providers?: Json
          anonymize_parties?: boolean
          budget_cap_sar?: number | null
          created_at?: string
          fallback_model_id?: string | null
          fallback_provider?: string | null
          free_only_mode?: boolean
          id?: string
          last_qualification_result?: Json
          previous_active_policy_id?: string | null
          primary_model_id?: string
          primary_provider?: string
          prompt_version?: string
          schema_version?: string
          status?: string
          task_type?: string
          updated_at?: string
          user_id?: string
          version_no?: number
          workspace_id?: string | null
        }
        Relationships: []
      }
      boq_comparison_batches: {
        Row: {
          created_at: string
          created_by: string
          estimate_version_no: number
          execution_model_id: string | null
          id: string
          parent_batch_id: string | null
          pinned_model_id: string
          pinned_provider: string
          project_id: string
          quota_remaining_hint: string | null
          requests_completed: number
          requests_planned: number
          source: string
          status: string
          task_policy_id: string | null
          task_policy_version: number
          tender_id: string | null
          total_items: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string
          estimate_version_no?: number
          execution_model_id?: string | null
          id?: string
          parent_batch_id?: string | null
          pinned_model_id?: string
          pinned_provider?: string
          project_id: string
          quota_remaining_hint?: string | null
          requests_completed?: number
          requests_planned?: number
          source?: string
          status?: string
          task_policy_id?: string | null
          task_policy_version?: number
          tender_id?: string | null
          total_items?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          estimate_version_no?: number
          execution_model_id?: string | null
          id?: string
          parent_batch_id?: string | null
          pinned_model_id?: string
          pinned_provider?: string
          project_id?: string
          quota_remaining_hint?: string | null
          requests_completed?: number
          requests_planned?: number
          source?: string
          status?: string
          task_policy_id?: string | null
          task_policy_version?: number
          tender_id?: string | null
          total_items?: number
          updated_at?: string
        }
        Relationships: []
      }
      boq_comparison_items: {
        Row: {
          allow_incomplete_pricing: boolean
          alternatives: Json
          applied_at: string | null
          applied_recall_batch_id: string | null
          apply_error: string | null
          apply_idempotency_key: string | null
          apply_status: string
          batch_id: string
          boq_item_id: string
          confidence_score: number
          created_at: string
          decided_at: string | null
          decided_by: string | null
          differences_ar: Json
          direct_unit_cost: number | null
          evidence_ids: Json
          existing_direct_unit_cost: number | null
          existing_line_total: number | null
          existing_unit_rate: number | null
          id: string
          incomplete_pricing: boolean
          item_no: string
          line_total_selling: number | null
          match_status: string
          missing_price_count: number
          owner_description: string
          owner_quantity: number
          owner_spec: string
          owner_unit: string
          price_sources: Json
          project_id: string
          proposed_candidate_code: string | null
          proposed_candidate_id: string | null
          proposed_candidate_title: string | null
          proposed_candidate_version_id: string | null
          proposed_unit_rate: number | null
          replace_existing_analysis: boolean
          review_decision: string
          scope_conflict: boolean
          section_name: string
          selected_candidate_id: string | null
          selected_candidate_version_id: string | null
          sheet_order: number
          snapshot_hash: string
          uom_conflict: boolean
          updated_at: string
        }
        Insert: {
          allow_incomplete_pricing?: boolean
          alternatives?: Json
          applied_at?: string | null
          applied_recall_batch_id?: string | null
          apply_error?: string | null
          apply_idempotency_key?: string | null
          apply_status?: string
          batch_id: string
          boq_item_id: string
          confidence_score?: number
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          differences_ar?: Json
          direct_unit_cost?: number | null
          evidence_ids?: Json
          existing_direct_unit_cost?: number | null
          existing_line_total?: number | null
          existing_unit_rate?: number | null
          id?: string
          incomplete_pricing?: boolean
          item_no?: string
          line_total_selling?: number | null
          match_status?: string
          missing_price_count?: number
          owner_description?: string
          owner_quantity?: number
          owner_spec?: string
          owner_unit?: string
          price_sources?: Json
          project_id: string
          proposed_candidate_code?: string | null
          proposed_candidate_id?: string | null
          proposed_candidate_title?: string | null
          proposed_candidate_version_id?: string | null
          proposed_unit_rate?: number | null
          replace_existing_analysis?: boolean
          review_decision?: string
          scope_conflict?: boolean
          section_name?: string
          selected_candidate_id?: string | null
          selected_candidate_version_id?: string | null
          sheet_order?: number
          snapshot_hash?: string
          uom_conflict?: boolean
          updated_at?: string
        }
        Update: {
          allow_incomplete_pricing?: boolean
          alternatives?: Json
          applied_at?: string | null
          applied_recall_batch_id?: string | null
          apply_error?: string | null
          apply_idempotency_key?: string | null
          apply_status?: string
          batch_id?: string
          boq_item_id?: string
          confidence_score?: number
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          differences_ar?: Json
          direct_unit_cost?: number | null
          evidence_ids?: Json
          existing_direct_unit_cost?: number | null
          existing_line_total?: number | null
          existing_unit_rate?: number | null
          id?: string
          incomplete_pricing?: boolean
          item_no?: string
          line_total_selling?: number | null
          match_status?: string
          missing_price_count?: number
          owner_description?: string
          owner_quantity?: number
          owner_spec?: string
          owner_unit?: string
          price_sources?: Json
          project_id?: string
          proposed_candidate_code?: string | null
          proposed_candidate_id?: string | null
          proposed_candidate_title?: string | null
          proposed_candidate_version_id?: string | null
          proposed_unit_rate?: number | null
          replace_existing_analysis?: boolean
          review_decision?: string
          scope_conflict?: boolean
          section_name?: string
          selected_candidate_id?: string | null
          selected_candidate_version_id?: string | null
          sheet_order?: number
          snapshot_hash?: string
          uom_conflict?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      boq_matching_decisions: {
        Row: {
          applied_at: string | null
          applied_by: string | null
          boq_excel_version_id: string | null
          boq_item_id: string
          candidates: Json
          conflict_flags: Json
          created_at: string
          decision_status: string
          id: string
          match_reasons: Json
          project_id: string
          recall_batch_id: string | null
          rolled_back_at: string | null
          selected_template_code: string | null
          selected_template_version: number | null
        }
        Insert: {
          applied_at?: string | null
          applied_by?: string | null
          boq_excel_version_id?: string | null
          boq_item_id: string
          candidates?: Json
          conflict_flags?: Json
          created_at?: string
          decision_status?: string
          id?: string
          match_reasons?: Json
          project_id: string
          recall_batch_id?: string | null
          rolled_back_at?: string | null
          selected_template_code?: string | null
          selected_template_version?: number | null
        }
        Update: {
          applied_at?: string | null
          applied_by?: string | null
          boq_excel_version_id?: string | null
          boq_item_id?: string
          candidates?: Json
          conflict_flags?: Json
          created_at?: string
          decision_status?: string
          id?: string
          match_reasons?: Json
          project_id?: string
          recall_batch_id?: string | null
          rolled_back_at?: string | null
          selected_template_code?: string | null
          selected_template_version?: number | null
        }
        Relationships: []
      }
      quote_scan_triage_lines: {
        Row: {
          bucket: string
          bucket_reason: string | null
          cell_ref: string | null
          created_at: string
          file_sha256: string
          file_version: number
          id: string
          is_bank_redacted: boolean
          page_number: number | null
          project_id: string
          quote_id: string | null
          redacted_original_text: string
          reviewed_at: string | null
          reviewed_by: string | null
          reviewer_decision: string
          row_number: number | null
        }
        Insert: {
          bucket: string
          bucket_reason?: string | null
          cell_ref?: string | null
          created_at?: string
          file_sha256: string
          file_version?: number
          id?: string
          is_bank_redacted?: boolean
          page_number?: number | null
          project_id: string
          quote_id?: string | null
          redacted_original_text: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_decision?: string
          row_number?: number | null
        }
        Update: {
          bucket?: string
          bucket_reason?: string | null
          cell_ref?: string | null
          created_at?: string
          file_sha256?: string
          file_version?: number
          id?: string
          is_bank_redacted?: boolean
          page_number?: number | null
          project_id?: string
          quote_id?: string | null
          redacted_original_text?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_decision?: string
          row_number?: number | null
        }
        Relationships: []
      }
      quote_line_translations: {
        Row: {
          created_at: string
          glossary_version: string
          id: string
          project_id: string
          quote_id: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          source_lang: string
          source_text: string
          target_lang: string
          translated_text: string
          triage_line_id: string | null
          verification_status: string
        }
        Insert: {
          created_at?: string
          glossary_version?: string
          id?: string
          project_id: string
          quote_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_lang: string
          source_text: string
          target_lang: string
          translated_text: string
          triage_line_id?: string | null
          verification_status?: string
        }
        Update: {
          created_at?: string
          glossary_version?: string
          id?: string
          project_id?: string
          quote_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_lang?: string
          source_text?: string
          target_lang?: string
          translated_text?: string
          triage_line_id?: string | null
          verification_status?: string
        }
        Relationships: []
      }
      assembly_coverage_records: {
        Row: {
          assembly_code: string | null
          assembly_id: string
          assembly_version: number
          boq_item_id: string
          coverage_status: string
          created_at: string
          csi_division: string | null
          evidence_note: string | null
          excluded_scopes: Json
          id: string
          included_scopes: Json
          project_id: string
          tender_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          assembly_code?: string | null
          assembly_id: string
          assembly_version?: number
          boq_item_id: string
          coverage_status?: string
          created_at?: string
          csi_division?: string | null
          evidence_note?: string | null
          excluded_scopes?: Json
          id?: string
          included_scopes?: Json
          project_id: string
          tender_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          assembly_code?: string | null
          assembly_id?: string
          assembly_version?: number
          boq_item_id?: string
          coverage_status?: string
          created_at?: string
          csi_division?: string | null
          evidence_note?: string | null
          excluded_scopes?: Json
          id?: string
          included_scopes?: Json
          project_id?: string
          tender_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      workspace_memberships: {
        Row: {
          created_at: string
          id: string
          role: "pricing_engineer" | "procurement" | "discipline_reviewer" | "approver" | "data_admin"
          user_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: "pricing_engineer" | "procurement" | "discipline_reviewer" | "approver" | "data_admin"
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: "pricing_engineer" | "procurement" | "discipline_reviewer" | "approver" | "data_admin"
          user_id?: string
          workspace_id?: string
        }
        Relationships: []
      }
      boq_excel_versions: {
        Row: {
          created_at: string
          file_name: string
          file_sha256: string
          id: string
          imported_count: number
          original_workbook_b64: string | null
          project_id: string
          sheet_names: Json
          status: string
          tender_id: string | null
          user_id: string
          writeback_map: Json
        }
        Insert: {
          created_at?: string
          file_name: string
          file_sha256: string
          id?: string
          imported_count?: number
          original_workbook_b64?: string | null
          project_id: string
          sheet_names?: Json
          status?: string
          tender_id?: string | null
          user_id: string
          writeback_map?: Json
        }
        Update: {
          created_at?: string
          file_name?: string
          file_sha256?: string
          id?: string
          imported_count?: number
          original_workbook_b64?: string | null
          project_id?: string
          sheet_names?: Json
          status?: string
          tender_id?: string | null
          user_id?: string
          writeback_map?: Json
        }
        Relationships: []
      }
      project_rfi_addenda: {
        Row: {
          answered_at: string | null
          cost_impact_sar: number
          created_at: string
          due_date: string | null
          entry_type: string
          id: string
          impacted_boq_item_ids: Json
          project_id: string
          question_text: string | null
          ref_no: string
          response_text: string | null
          status: string
          tender_id: string | null
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          answered_at?: string | null
          cost_impact_sar?: number
          created_at?: string
          due_date?: string | null
          entry_type?: string
          id?: string
          impacted_boq_item_ids?: Json
          project_id: string
          question_text?: string | null
          ref_no: string
          response_text?: string | null
          status?: string
          tender_id?: string | null
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          answered_at?: string | null
          cost_impact_sar?: number
          created_at?: string
          due_date?: string | null
          entry_type?: string
          id?: string
          impacted_boq_item_ids?: Json
          project_id?: string
          question_text?: string | null
          ref_no?: string
          response_text?: string | null
          status?: string
          tender_id?: string | null
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      tender_evaluations: {
        Row: {
          client_relationship_score: number
          commercial_capacity_score: number
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decision: string
          decision_rationale: string | null
          id: string
          margin_attractiveness_score: number
          overall_score: number
          project_id: string
          risk_exposure_score: number
          technical_fit_score: number
          tender_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          client_relationship_score?: number
          commercial_capacity_score?: number
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision?: string
          decision_rationale?: string | null
          id?: string
          margin_attractiveness_score?: number
          overall_score?: number
          project_id: string
          risk_exposure_score?: number
          technical_fit_score?: number
          tender_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          client_relationship_score?: number
          commercial_capacity_score?: number
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision?: string
          decision_rationale?: string | null
          id?: string
          margin_attractiveness_score?: number
          overall_score?: number
          project_id?: string
          risk_exposure_score?: number
          technical_fit_score?: number
          tender_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      knowledge_item_templates: {
        Row: Record<string, any> & {
          id: string
          workspace_id: string
          code: string
          category_type: string
          scope: string
          title_ar: string
          unit: string
          status: string
        }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      knowledge_template_versions: {
        Row: Record<string, any> & {
          id: string
          template_id: string
          workspace_id: string
          version_no: number
          basis: string
          direct_unit_cost: number
          unit: string
          title_ar: string
          status: string
        }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      knowledge_price_evidence: {
        Row: Record<string, any> & {
          id: string
          workspace_id: string
          source_type: string
          resource_type: string
          title_ar: string
          unit: string
          direct_unit_price: number
          price_date: string
          verification_status: string
          scope: string
        }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      estimate_versions: {
        Row: Record<string, any> & { id: string; project_id: string; version_no: number; state: string; row_version: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      indirect_cost_lines: {
        Row: Record<string, any> & { id: string; project_id: string; cost_scope_id: string; driver: string; total_cost: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      tender_holds: {
        Row: Record<string, any> & { id: string; project_id: string; tender_id: string; hold_ref: string; subject: string; status: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      readiness_runs: {
        Row: Record<string, any> & { id: string; project_id: string; tender_id: string; input_hash: string; overall_state: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      comparison_packages: {
        Row: Record<string, any> & { id: string; project_id: string; title_ar: string; target_unit: string; work_quantity: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_diff_runs: {
        Row: Record<string, any> & { id: string; project_id: string; old_label: string; new_label: string; status: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      knowledge_audit_logs: {
        Row: Record<string, any> & { id: string; workspace_id: string; action: string; entity_type: string; entity_id: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      knowledge_template_components: {
        Row: Record<string, any> & { id: string; template_version_id: string; workspace_id: string; resource_type: string; quantity: number; unit_price: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      submission_stagings: {
        Row: Record<string, any> & { id: string; workspace_id: string; project_id: string; tender_id: string; estimate_version_id: string; estimate_version_no: number; readiness_input_hash: string; workbook_mode: string; storage_path: string; export_sha256: string; status: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      analysis_import_mappings: {
        Row: Record<string, any> & { id: string; workspace_id: string; name: string; mapping_version: number; header_fingerprint: string; header_row_index: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      project_cost_baselines: {
        Row: Record<string, any> & { id: string; workspace_id: string; project_id: string; boq_item_id: string; work_unit: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      cost_control_measurements: {
        Row: Record<string, any> & { id: string; workspace_id: string; baseline_id: string; project_id: string; period_label: string; completed_work_qty: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      template_drafts: {
        Row: { id: string; workspace_id: string; template_id: string; base_template_id: string | null; base_version_no: number; owner_id: string; revision: number; status: string; payload: Json; updated_at: string }
        Insert: { id?: string; workspace_id: string; template_id: string; base_template_id?: string | null; base_version_no?: number; owner_id: string; revision?: number; status?: string; payload: Json; updated_at?: string }
        Update: { id?: string; workspace_id?: string; template_id?: string; base_template_id?: string | null; base_version_no?: number; owner_id?: string; revision?: number; status?: string; payload: Json; updated_at?: string }
        Relationships: []
      }
      template_operation_receipts: {
        Row: { id: string; workspace_id: string; operation_id: string; payload_hash: string; result_payload: Json; created_by: string; created_at: string }
        Insert: { id?: string; workspace_id: string; operation_id: string; payload_hash: string; result_payload: Json; created_by: string; created_at?: string }
        Update: { id?: string; workspace_id?: string; operation_id?: string; payload_hash?: string; result_payload?: Json; created_by?: string; created_at?: string }
        Relationships: []
      }
      pricing_estimate_versions: {
        Row: { id: string; workspace_id: string; project_id: string; tender_id: string | null; version_no: number; source_scenario_id: string | null; input_hash: string; server_state_hash: string; total_direct_cost: number; total_estimated_cost: number; net_selling_price: number; estimated_profit: number; summary_json: Json; created_by: string; created_at: string }
        Insert: { id?: string; workspace_id: string; project_id: string; tender_id?: string | null; version_no: number; source_scenario_id?: string | null; input_hash: string; server_state_hash: string; total_direct_cost?: number; total_estimated_cost?: number; net_selling_price?: number; estimated_profit?: number; summary_json?: Json; created_by: string; created_at?: string }
        Update: { id?: string; workspace_id?: string; project_id?: string; tender_id?: string | null; version_no?: number; source_scenario_id?: string | null; input_hash?: string; server_state_hash?: string; total_direct_cost?: number; total_estimated_cost?: number; net_selling_price?: number; estimated_profit?: number; summary_json?: Json; created_by?: string; created_at?: string }
        Relationships: []
      }
      rfq_supplier_tokens: {
        Row: { id: string; rfq_id: string; workspace_id: string; supplier_name: string; token_hash: string; expires_at: string; submitted_at: string | null; created_at: string }
        Insert: { id?: string; rfq_id: string; workspace_id: string; supplier_name: string; token_hash: string; expires_at: string; submitted_at?: string | null; created_at?: string }
        Update: { id?: string; rfq_id?: string; workspace_id?: string; supplier_name?: string; token_hash?: string; expires_at?: string; submitted_at?: string | null; created_at?: string }
        Relationships: []
      }
      pricing_scenarios: {
        Row: { id: string; workspace_id: string; project_id: string; tender_id: string | null; name: string; base_input_hash: string; indirect_pct_override: number | null; overhead_pct_override: number | null; risk_pct_override: number | null; profit_pct_override: number | null; resource_multipliers: Json; status: string; revision: number; created_by: string; created_at: string; updated_at: string }
        Insert: { id?: string; workspace_id: string; project_id: string; tender_id?: string | null; name: string; base_input_hash: string; indirect_pct_override?: number | null; overhead_pct_override?: number | null; risk_pct_override?: number | null; profit_pct_override?: number | null; resource_multipliers?: Json; status?: string; revision?: number; created_by: string; created_at?: string; updated_at?: string }
        Update: { id?: string; workspace_id?: string; project_id?: string; tender_id?: string | null; name?: string; base_input_hash?: string; indirect_pct_override?: number | null; overhead_pct_override?: number | null; risk_pct_override?: number | null; profit_pct_override?: number | null; resource_multipliers?: Json; status?: string; revision?: number; created_by?: string; created_at?: string; updated_at?: string }
        Relationships: []
      }
      pricing_scenario_overrides: {
        Row: { id: string; scenario_id: string; workspace_id: string; boq_item_id: string; manual_unit_price: number | null; notes: string | null; created_at: string }
        Insert: { id?: string; scenario_id: string; workspace_id: string; boq_item_id: string; manual_unit_price?: number | null; notes?: string | null; created_at?: string }
        Update: { id?: string; scenario_id?: string; workspace_id?: string; boq_item_id?: string; manual_unit_price?: number | null; notes?: string | null; created_at?: string }
        Relationships: []
      }
      pricing_scenario_receipts: {
        Row: { id: string; workspace_id: string; operation_id: string; payload_hash: string; result_payload: Json; created_by: string; created_at: string }
        Insert: { id?: string; workspace_id: string; operation_id: string; payload_hash: string; result_payload: Json; created_by: string; created_at?: string }
        Update: { id?: string; workspace_id?: string; operation_id: string; payload_hash?: string; result_payload?: Json; created_by?: string; created_at?: string }
        Relationships: []
      }
      boq_revision_scopes: {
        Row: Record<string, any> & { id: string; project_id: string; tender_id: string | null; owner_id: string; next_rev_no: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_revisions: {
        Row: Record<string, any> & { id: string; scope_id: string; project_id: string; tender_id: string | null; rev_no: number; state: string; row_version: number; content_hash: string; total_direct_cost: number; total_selling_price: number; total_vat: number; total_gross_price: number }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_revision_comparisons: {
        Row: Record<string, any> & { id: string; scope_id: string; base_revision_id: string; new_revision_id: string; status: string; summary_json: Json }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_revision_match_groups: {
        Row: Record<string, any> & { id: string; comparison_id: string; group_type: string; decision: string; diff_tags: string[] }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_revision_match_members: {
        Row: Record<string, any> & { id: string; group_id: string; comparison_id: string; side: string; boq_item_id: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_revision_events: {
        Row: Record<string, any> & { id: string; revision_id: string; actor_id: string; event_type: string; created_at: string }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      boq_revision_receipts: {
        Row: Record<string, any> & { id: string; scope_id: string; operation_id: string; request_hash: string; result_json: Json }
        Insert: Record<string, any>
        Update: Record<string, any>
        Relationships: []
      }
      crews: {
        Row: { id: string; workspace_id: string; code: string; name_ar: string; name_en: string | null; trade: string; members_json: Json; daily_cost_sar: number; is_reference: boolean; created_at: string }
        Insert: { id?: string; workspace_id: string; code: string; name_ar: string; name_en?: string | null; trade: string; members_json?: Json; daily_cost_sar?: number; is_reference?: boolean; created_at?: string }
        Update: { id?: string; workspace_id?: string; code?: string; name_ar?: string; name_en?: string | null; trade?: string; members_json?: Json; daily_cost_sar?: number; is_reference?: boolean; created_at?: string }
        Relationships: []
      }
      productivity_rates: {
        Row: { id: string; workspace_id: string; crew_id: string | null; activity_name_ar: string; activity_name_en: string | null; csi_code: string | null; unit: string; daily_output: number; difficulty_factor: number; source_label: string; created_at: string }
        Insert: { id?: string; workspace_id: string; crew_id?: string | null; activity_name_ar: string; activity_name_en?: string | null; csi_code?: string | null; unit: string; daily_output: number; difficulty_factor?: number; source_label?: string; created_at?: string }
        Update: { id?: string; workspace_id?: string; crew_id?: string | null; activity_name_ar?: string; activity_name_en?: string | null; csi_code?: string | null; unit?: string; daily_output?: number; difficulty_factor?: number; source_label?: string; created_at?: string }
        Relationships: []
      }
      rfq_requests: {
        Row: { id: string; workspace_id: string; project_id: string; tender_id: string | null; title: string; due_date: string | null; hide_owner_name: boolean; hide_sensitive_quantities: boolean; items_json: Json; status: string; created_by: string; created_at: string }
        Insert: { id?: string; workspace_id: string; project_id: string; tender_id?: string | null; title: string; due_date?: string | null; hide_owner_name?: boolean; hide_sensitive_quantities?: boolean; items_json?: Json; status?: string; created_by: string; created_at?: string }
        Update: { id?: string; workspace_id?: string; project_id?: string; tender_id?: string | null; title?: string; due_date?: string | null; hide_owner_name?: boolean; hide_sensitive_quantities?: boolean; items_json?: Json; status?: string; created_by?: string; created_at?: string }
        Relationships: []
      }
      rfq_quotes: {
        Row: { id: string; rfq_id: string; workspace_id: string; supplier_name: string; unit_prices_json: Json; transport_cost_sar: number; delivery_days: number; payment_terms: string | null; validity_days: number; is_awarded: boolean; award_reason: string | null; created_at: string }
        Insert: { id?: string; rfq_id: string; workspace_id: string; supplier_name: string; unit_prices_json?: Json; transport_cost_sar?: number; delivery_days?: number; payment_terms?: string | null; validity_days?: number; is_awarded?: boolean; award_reason?: string | null; created_at?: string }
        Update: { id?: string; rfq_id?: string; workspace_id?: string; supplier_name?: string; unit_prices_json?: Json; transport_cost_sar?: number; delivery_days?: number; payment_terms?: string | null; validity_days?: number; is_awarded?: boolean; award_reason?: string | null; created_at?: string }
        Relationships: []
      }
      bid_no_bid_assessments: {
        Row: { id: string; workspace_id: string; project_id: string; criteria_json: Json; total_score: number; decision: string; notes: string | null; approved_by: string | null; created_at: string }
        Insert: { id?: string; workspace_id: string; project_id: string; criteria_json?: Json; total_score?: number; decision: string; notes?: string | null; approved_by?: string | null; created_at?: string }
        Update: { id?: string; workspace_id?: string; project_id?: string; criteria_json?: Json; total_score?: number; decision?: string; notes?: string | null; approved_by?: string | null; created_at?: string }
        Relationships: []
      }
      tender_outcomes: {
        Row: { id: string; workspace_id: string; project_id: string; tender_id: string | null; our_bid_sar: number; winning_bid_sar: number | null; our_rank: number | null; competitor_count: number | null; outcome: string; reason: string | null; key_divisions: Json; recorded_at: string }
        Insert: { id?: string; workspace_id: string; project_id: string; tender_id?: string | null; our_bid_sar: number; winning_bid_sar?: number | null; our_rank?: number | null; competitor_count?: number | null; outcome: string; reason?: string | null; key_divisions?: Json; recorded_at?: string }
        Update: { id?: string; workspace_id?: string; project_id?: string; tender_id?: string | null; our_bid_sar?: number; winning_bid_sar?: number | null; our_rank?: number | null; competitor_count?: number | null; outcome?: string; reason?: string | null; key_divisions?: Json; recorded_at?: string }
        Relationships: []
      }
      operational_gates: {
        Row: { id: string; gate_key: string; scope_type: string; scope_id: string | null; is_paused: boolean; reason: string | null; updated_by: string | null; updated_at: string }
        Insert: { id?: string; gate_key: string; scope_type: string; scope_id?: string | null; is_paused?: boolean; reason?: string | null; updated_by?: string | null; updated_at?: string }
        Update: { id?: string; gate_key?: string; scope_type?: string; scope_id?: string | null; is_paused?: boolean; reason?: string | null; updated_by?: string | null; updated_at?: string }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      get_rfq_by_supplier_token: {
        Args: { p_token_hash: string }
        Returns: Json
      }
      submit_rfq_quote_by_token: {
        Args: {
          p_token_hash: string
          p_unit_prices_json: Json
          p_transport_cost_sar: number
          p_delivery_days: number
          p_payment_terms: string | null
          p_validity_days: number
        }
        Returns: Json
      }
      approve_pricing_scenario_atomic: {
        Args: {
          p_workspace_id: string
          p_scenario_id: string
          p_expected_revision: number
          p_operation_id: string
          p_payload_hash: string
          p_current_input_hash: string
        }
        Returns: Json
      }
      is_operational_gate_paused: {
        Args: {
          p_gate_key: string
          p_workspace_id?: string | null
          p_project_id?: string | null
        }
        Returns: boolean
      }
      save_template_draft_atomic: {
        Args: {
          p_workspace_id: string
          p_template_id: string
          p_base_template_id: string | null
          p_base_version_no: number
          p_expected_revision: number
          p_operation_id: string
          p_payload_hash: string
          p_approve: boolean
          p_payload: Json
        }
        Returns: Json
      }
      reserve_ai_quota_and_lease: {
        Args: {
          p_workspace_id: string
          p_task_type: string
          p_daily_limit?: number
          p_max_concurrent?: number
          p_lease_ttl_seconds?: number
        }
        Returns: Json
      }
      release_ai_concurrency_lease: {
        Args: {
          p_lease_id: string
        }
        Returns: undefined
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      save_knowledge_template_atomic: {
        Args: {
          p_project_id: string
          p_boq_item_id: string
          p_code: string
          p_csi_section_code: string
          p_category_type: string
          p_scope: string
          p_title_ar: string
          p_title_en: string
          p_unit: string
          p_assumptions?: string | null
          p_included_scopes?: Json
          p_excluded_scopes?: Json
          p_idempotency_key?: string | null
          p_expected_boq_updated_at?: string | null
          p_target_template_id?: string | null
        }
        Returns: Database["public"]["Tables"]["knowledge_template_versions"]["Row"]
      }
      submit_tender_version: {
        Args: {
          p_tender_id: string
          p_project_id: string
          p_idempotency_key: string
          p_request_hash?: string | null
          p_estimate_version_id?: string | null
          p_staging_id?: string | null
          p_readiness_run_id?: string | null
          p_expected_row_version?: number | null
          p_currency?: string
          p_pricing_policy?: string
          p_document_ref?: string | null
          p_vat_rate?: number
          p_holds_snapshot?: Json
          p_qualifications?: Json
          p_fallback_items_snapshot?: Json
        }
        Returns: Database["public"]["Tables"]["tender_submissions"]["Row"]
      }
      get_or_bootstrap_my_workspace: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      create_client_with_company_link_atomic: {
        Args: {
          p_workspace_id: string
          p_company_id: string
          p_code: string
          p_name: string
          p_type?: string
          p_sector?: string | null
          p_contacts?: Json
          p_notes?: string | null
          p_contact_name?: string | null
          p_contact_email?: string | null
          p_contact_phone?: string | null
        }
        Returns: Json
      }
      link_legacy_project_atomic: {
        Args: {
          p_project_id: string
          p_company_id: string
          p_client_id: string
        }
        Returns: Json
      }
      archive_company_atomic: {
        Args: {
          p_company_id: string
        }
        Returns: Json
      }
      get_legacy_linking_status: {
        Args: { p_workspace_id?: string | null }
        Returns: Json
      }
      finalize_legacy_project_constraints: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_my_access_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      is_active_approved_user: {
        Args: { _user_id: string }
        Returns: boolean
      }
      has_active_company_access: {
        Args: { _user_id: string; _company_id: string }
        Returns: boolean
      }
      has_active_workspace_access: {
        Args: { _user_id: string; _workspace_id: string; _required_roles?: string[] | null }
        Returns: boolean
      }
      can_create_company_in_workspace: {
        Args: { _user_id: string; _workspace_id: string }
        Returns: boolean
      }
      can_access_company: {
        Args: { _user_id: string; _company_id: string; _require_write?: boolean }
        Returns: boolean
      }
      can_access_project: {
        Args: { _user_id: string; _project_id: string; _require_write?: boolean }
        Returns: boolean
      }
    }
    Enums: {
      app_role: "admin" | "estimation_manager" | "estimator" | "viewer"
      project_status:
        | "studying"
        | "submitted_to_medial_man"
        | "submitted_to_client"
        | "waiting_for_reply"
        | "inquiries_sent"
        | "answers_received"
        | "on_hold"
        | "client_rejected"
        | "construction_ongoing"
        | "construction_complete"
        | "finished"
        | "closed"
      resource_type: "material" | "labor" | "equipment" | "subcontractor" | "quality_control"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "estimation_manager", "estimator", "viewer"],
      project_status: [
        "studying",
        "submitted_to_medial_man",
        "submitted_to_client",
        "waiting_for_reply",
        "inquiries_sent",
        "answers_received",
        "on_hold",
        "client_rejected",
        "construction_ongoing",
        "construction_complete",
        "finished",
        "closed",
      ],
      resource_type: ["material", "labor", "equipment", "subcontractor", "quality_control"],
    },
  },
} as const
