use core::panic;
use std::fs;
use std::path;

use proc_macro::TokenStream;
use proc_macro2::Span;
use quote::quote;
use syn::ItemFn;

use darling::ast::NestedMeta;
use darling::FromMeta;

#[derive(Debug, FromMeta)]
pub struct MacroArgs4ExpandStructSelector {
    #[darling(default)]
    path: path::PathBuf,
    #[darling(default)]
    subpath: path::PathBuf,
}

pub fn expand_struct_selector(
    attr: TokenStream,
    ast: &mut ItemFn,
) -> Result<TokenStream, syn::Error> {
    let attr_args = NestedMeta::parse_meta_list(attr.into())?;
    let args = MacroArgs4ExpandStructSelector::from_list(&attr_args)?;

    let name_in = ast.sig.inputs.iter().any(|fn_arg| {
        if let syn::FnArg::Typed(pat_type) = fn_arg {
            if !pat_type.attrs.is_empty() {
                return false;
            }

            if let syn::Pat::Ident(pat_ident) = &*pat_type.pat {
                if !(pat_ident.ident == "name"
                    && pat_ident.attrs.is_empty()
                    && pat_ident.by_ref.is_none()
                    && pat_ident.mutability.is_none()
                    && pat_ident.subpat.is_none())
                {
                    return false;
                }
            } else {
                return false;
            }

            let is_valid_name_ty = match &*pat_type.ty {
                syn::Type::Path(type_path) => {
                    type_path.qself.is_none()
                        && type_path.path.leading_colon.is_none()
                        && type_path.path.segments.len() == 1
                        && type_path.path.segments[0].ident == "String"
                        && matches!(type_path.path.segments[0].arguments, syn::PathArguments::None)
                }
                syn::Type::Reference(type_ref) => {
                    type_ref.mutability.is_none()
                        && matches!(
                            &*type_ref.elem,
                            syn::Type::Path(tp)
                                if tp.qself.is_none()
                                    && tp.path.leading_colon.is_none()
                                    && tp.path.segments.len() == 1
                                    && tp.path.segments[0].ident == "str"
                                    && matches!(tp.path.segments[0].arguments, syn::PathArguments::None)
                        )
                }
                _ => false,
            };
            if is_valid_name_ty {
                return true;
            }
        }
        false
    });

    if !name_in {
        return Err(syn::Error::new_spanned(
            &ast.sig.inputs,
            "The function should have the reservedargument named 'name: String'",
        ));
    }

    let mut resutlt_out = false;
    if let syn::ReturnType::Type(_, box_type) = &ast.sig.output {
        if let syn::Type::Path(path) = &**box_type {
            if path.qself.is_none()
                && path.path.leading_colon.is_none()
                && path.path.segments.len() == 1
                && path.path.segments[0].ident == "Result"
            {
                resutlt_out = true;
            }
        }
    }

    if !resutlt_out {
        return Err(syn::Error::new_spanned(
            &ast.sig.output,
            "The function should return Result<_, Box<dyn std::error::Error>>",
        ));
    }

    let body: Vec<_> = ast.block.stmts.iter().map(|s| quote! { #s }).collect();

    let mut file_list: Vec<((String, String), (String, String))> = Vec::new();
    let candidate_paths = [
        args.path.clone(),
        args.subpath.clone(),
        std::env::var("CARGO_MANIFEST_DIR")
            .map(|m| path::PathBuf::from(m).join(&args.path))
            .unwrap_or_default(),
        std::env::var("CARGO_MANIFEST_DIR")
            .map(|m| path::PathBuf::from(m).join(&args.subpath))
            .unwrap_or_default(),
    ];

    let target_path = candidate_paths
        .into_iter()
        .find(|p| !p.as_os_str().is_empty() && p.exists());

    let Some(target_path) = target_path else {
        return Err(syn::Error::new_spanned(
            &ast.sig.output,
            "The path is not exist.",
        ));
    };
    let Ok(paths) = fs::read_dir(target_path) else {
        return Err(syn::Error::new_spanned(
            &ast.sig.output,
            "The path is not a directory",
        ));
    };

    let Ok(re) = regex::Regex::new(
        r#"#\[(register_macro_derive_and_attr::)?register_struct\(name\s*=\s*\\?\"(?<arg1>[a-zA-Z0-9_]+)/(?<arg2>[a-zA-Z0-9_]+)\\?\"\)\]"#,
    ) else {
        panic!("can not create regex");
    };

    for file_path in paths.flatten().map(|entry| entry.path()) {
        let metadata = fs::metadata(&file_path).unwrap_or_else(|_| {
            panic!("can not get metadata of the file({})", file_path.display())
        });
        let file_type = metadata.file_type();
        if file_type.is_dir() {
            let Ok(file_dir) = fs::read_dir(&file_path) else {
                continue;
            };
            for entry in file_dir.flatten() {
                let entry = entry.path();
                let is_rs = entry
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("rs"));
                let is_mod = entry.file_name().is_some_and(|name| name == "mod.rs");
                if is_rs && !is_mod {
                    let file_name = (
                        file_path.file_stem().unwrap().to_string_lossy().into_owned(),
                        entry.file_stem().unwrap().to_string_lossy().into_owned(),
                    );
                    let Ok(file_content) = fs::read_to_string(&entry) else {
                        panic!("can not read the file({})", entry.to_string_lossy());
                    };

                    if let Some(caps) = re.captures(&file_content) {
                        let Some(s1) = caps.name("arg1") else {
                            panic!(
                                "can not find the arg(1) in register_struct macro in the file({})",
                                entry.to_string_lossy()
                            );
                        };
                        let Some(s2) = caps.name("arg2") else {
                            panic!(
                                "can not find the arg(2) in register_struct macro in the file({})",
                                entry.to_string_lossy()
                            );
                        };
                        let struct_name = (s1.as_str().to_string(), s2.as_str().to_string());
                        file_list.push((struct_name, file_name));
                    } else {
                        panic!(
                            "can not find register_struct macro in the file({})",
                            entry.to_string_lossy()
                        );
                    }
                }
            }
        }
    }

    let mut match_list = Vec::new();
    for (s1, s2) in &file_list {
        let lit = syn::LitStr::new(&format!("/kcsapi/{}/{}", s1.0, s1.1), Span::call_site());
        // let use_ident = syn::Ident::new(&format!("kcapi_main::{}::{}::Root;",s1 ,s2), Span::call_site());
        let ident_s2_0 = syn::Ident::new(&s2.0, Span::call_site());
        let ident_s2_1 = syn::Ident::new(&s2.1, Span::call_site());
        let idnet_crate = syn::Ident::new("kc_api_dto", Span::call_site());
        match_list.push(quote! {
            #lit => {
                use #idnet_crate::endpoints::#ident_s2_0::#ident_s2_1 as kcsapi_lib;
                #(#body)*
            },
        });
    }

    let match_wrap = quote! {
        match __selector_name {
            #(#match_list)*
            _ => {}
        }
    };

    let return_wrap = quote! {
        Err(Box::new(std::io::Error::other("The name is not match any word")))
    };

    ast.block.stmts.clear();
    ast.block.stmts.push(syn::parse_quote! {
        let __selector_name: &str = name.as_ref();
    });
    ast.block.stmts.push(syn::parse_quote! {
        #match_wrap
    });
    ast.block.stmts.push(syn::Stmt::Expr(syn::parse_quote! { #return_wrap }, None));

    let expanded = quote! {
        #ast
    };

    Ok(TokenStream::from(expanded))
}
